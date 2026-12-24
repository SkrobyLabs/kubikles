package main

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	v1 "k8s.io/api/core/v1"
	ext "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
	"k8s.io/client-go/rest"
	"sigs.k8s.io/yaml"

	"kubikles/pkg/k8s"
)

type location struct{ kind, ns, name string }
type document struct {
	source     *k8s.DependencyGraph
	nodes      []block
	request    int
	page, body string
	links      []location
}

func (d *document) addLink(kind, ns, name string) int {
	l := location{kind, ns, name}
	if name == "" {
		return -1
	}
	if i := slices.Index(d.links, l); i >= 0 {
		return i
	}
	d.links = append(d.links, l)
	return len(d.links) - 1
}
func (m *model) navigate(l location) tea.Cmd {
	if l.ns != "" {
		m.namespace = l.ns
	}
	m.filter = ""
	cmd := m.open(l.kind)
	m.target = l.name
	return cmd
}
func (m *model) follow() tea.Cmd {
	if len(m.links) == 0 || len(m.rows) == 0 {
		return nil
	}
	l := m.links[m.link]
	m.history = append(m.history, location{m.kind, m.namespace, m.rows[m.selected].id()})
	return m.navigate(l)
}
func (m *model) back() tea.Cmd {
	i := len(m.history) - 1
	l := m.history[i]
	m.history = m.history[:i]
	ns, name, _ := strings.Cut(l.name, "/")
	l.name = name
	cmd := m.navigate(l)
	m.targetNS = ns
	return cmd
}

func (m model) tabs() []string {
	if m.kind == "Pods" {
		return []string{"Details", "Containers", "Environment", "Volumes", "Events", "YAML", "Logs", "Dependencies"}
	}
	if strings.HasPrefix(m.kind, "cr:") {
		return []string{"Details", "Spec", "Status", "Schema", "YAML"}
	}
	return []string{"Details", "YAML", "Dependencies"}
}
func (m *model) nextTab(key string) tea.Cmd {
	tabs := m.tabs()
	step := 1
	if key == "left" || key == "shift+tab" {
		step = -1
	}
	return m.show(tabs[(m.tab+step+len(tabs))%len(tabs)])
}
func (m *model) inspect(key string) tea.Cmd {
	if len(m.rows) == 0 {
		return nil
	}
	r := m.rows[m.selected]
	switch key {
	case "y":
		return m.show("YAML")
	case "l":
		if len(r.containers) > 0 {
			return m.show("Logs")
		}
		return nil
	case "d":
		return m.show("Dependencies")
	}
	switch m.kind {
	case "Namespaces":
		m.namespace = r.name
		return m.open("Pods")
	case "Contexts":
		return m.switchContext(r.name)
	case "Definitions":
		if name := "cr:" + r.name; m.custom[name].title != "" {
			return m.open(name)
		}
	}
	return m.show("Details")
}
func (m *model) show(page string) tea.Cmd {
	if len(m.rows) == 0 {
		return nil
	}
	r := m.rows[m.selected]
	m.search = ""
	m.values = valueSelection{}
	m.graph = diagram{}
	m.page = page
	m.tab = max(0, slices.Index(m.tabs(), page))
	m.offset = 0
	m.link = 0
	m.links = nil
	m.request++
	m.refreshing = false
	doc := document{request: m.request, page: page}
	m.body = "Loading..."
	switch page {
	case "Logs":
		if len(r.containers) == 0 {
			m.body = "No containers"
			return nil
		}
		m.container = 0
		return m.loadLogs()
	case "Events":
		api := m.api
		return func() tea.Msg { doc.body = events(api, r); return doc }
	case "Dependencies":
		snapshot := *m
		return func() tea.Msg { snapshot.dependencies(&doc, r); return doc }
	case "YAML":
		m.body = asYAML(r.object)
	case "Spec", "Status":
		obj, _ := r.object.(map[string]any)
		m.body = asYAML(obj[strings.ToLower(page)])
	case "Schema":
		m.body = schemaText(m.resource().schema)
	default:
		m.renderInspector(r)
	}
	return nil
}
func (m *model) renderInspector(r row) {
	b := inspectorText{width: max(51, m.width-3)}
	if p, ok := r.object.(*v1.Pod); ok {
		b.pod(p, r, m.page)
	} else {
		b.line("-- %s", m.title(m.kind))
		field := func(k, v string) {
			if v != "" {
				b.field(fmt.Sprintf("  %-18s ", k), v)
			}
		}
		field("Name", r.name)
		if r.ns != "" {
			b.stats(info("Namespace", r.ns).to("Namespaces", "", r.ns))
		}
		if !b.resourceOverview(m.kind, r) {
			for _, f := range r.fields {
				field(f.title, f.value)
			}
			if len(r.fields) == 0 {
				field("Summary", r.detail)
			}
		}
		if obj, ok := r.object.(map[string]any); ok {
			for _, section := range []string{"metadata", "status"} {
				if obj[section] == nil {
					continue
				}
				b.line("\n-- %s", strings.ToUpper(section))
				for _, line := range strings.Split(strings.TrimSuffix(asYAML(obj[section]), "\n"), "\n") {
					prefix, value, found := strings.Cut(line, ": ")
					if found {
						b.field("  "+prefix+": ", value)
					} else {
						b.line("  %s", line)
					}
				}
			}
		}
	}
	m.body = b.String()
	if m.body == "" {
		m.body = "None"
	}
	m.values = valueSelection{request: m.request, fields: b.fields, decor: b.decor, selected: -1, clicked: -1}
	var doc document
	for i := range b.fields {
		t := b.decor[i].target
		doc.addLink(t.kind, t.ns, t.name)
	}
	m.links = doc.links
}
func asYAML(obj any) string {
	if obj == nil {
		return "Not available"
	}
	b, err := yaml.Marshal(obj)
	if err != nil {
		return err.Error()
	}
	return string(b)
}
func schemaText(s *ext.JSONSchemaProps) string {
	if s == nil {
		return "No schema published"
	}
	var b strings.Builder
	var walk func(string, *ext.JSONSchemaProps, int)
	walk = func(path string, v *ext.JSONSchemaProps, depth int) {
		if depth > 12 {
			return
		}
		fmt.Fprintf(&b, "%s  [%s]  %s\n", path, v.Type, v.Description)
		var keys []string
		for k := range v.Properties {
			keys = append(keys, k)
		}
		slices.Sort(keys)
		for _, k := range keys {
			child := v.Properties[k]
			walk(path+"."+k, &child, depth+1)
		}
		if v.Items != nil && v.Items.Schema != nil {
			walk(path+"[]", v.Items.Schema, depth+1)
		}
	}
	walk("$", s, 0)
	return b.String()
}
func (b *inspectorText) pod(p *v1.Pod, r row, page string) {
	line := b.line
	switch page {
	case "Details":
		b.podOverview(p, r)
	case "Volumes":
		for _, v := range p.Spec.Volumes {
			b.stats(volumeFact(v, r.ns))
			b.field("", strings.TrimSuffix(asYAML(v.VolumeSource), "\n"))
			line("")
		}
	case "Containers", "Environment":
		for _, group := range []struct {
			label  string
			spec   []v1.Container
			status []v1.ContainerStatus
		}{{"Init", p.Spec.InitContainers, p.Status.InitContainerStatuses}, {"Container", p.Spec.Containers, p.Status.ContainerStatuses}} {
			for _, c := range group.spec {
				label := group.label
				if c.RestartPolicy != nil && *c.RestartPolicy == v1.ContainerRestartPolicyAlways {
					label = "Sidecar"
				}
				title := strings.ToUpper(label) + " / " + c.Name
				if page == "Environment" {
					b.environment(c, r.ns, title)
				} else {
					line("-- %s %s", title, strings.Repeat("-", max(0, min(86, b.width)-len(title)-4)))
					for _, s := range group.status {
						if s.Name != c.Name {
							continue
						}
						b.WriteString("  ")
						b.paint(state(s.State), health(s.Ready), location{})
						b.WriteString("   ready=")
						b.value(fmt.Sprint(s.Ready))
						b.field("   restarts=", fmt.Sprint(s.RestartCount))
						if t := s.LastTerminationState.Terminated; t != nil {
							b.field("  Previous: ", fmt.Sprintf("%s (exit %d) %s", t.Reason, t.ExitCode, t.Message))
						}
					}
					b.containerTable(c, r)
					line("%s", strings.Repeat("-", min(86, b.width)))
				}
				line("")
			}
		}
	}
}

func events(api *rest.RESTClient, r row) string {
	if api == nil {
		return "Normal  Started  Sample container started"
	}
	p := r.object.(*v1.Pod)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	raw, err := api.Get().AbsPath(known["Events"].path(r.ns)).Param("fieldSelector", "involvedObject.uid="+string(p.UID)).DoRaw(ctx)
	if err != nil {
		return err.Error()
	}
	var list v1.EventList
	if err := json.Unmarshal(raw, &list); err != nil {
		return err.Error()
	}
	var b strings.Builder
	for _, e := range list.Items {
		fmt.Fprintf(&b, "%s %s %s (x%d)\n%s\n\n", e.LastTimestamp.Time.Format(time.RFC3339), e.Type, e.Reason, e.Count, e.Message)
	}
	if len(list.Items) == 0 {
		return "No events"
	}
	return b.String()
}

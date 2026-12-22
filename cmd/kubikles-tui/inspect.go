package main

import (
	"context"
	"encoding/json"
	"fmt"
	"kubikles/pkg/k8s"
	"slices"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	v1 "k8s.io/api/core/v1"
	ext "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
	"k8s.io/client-go/rest"
	"sigs.k8s.io/yaml"
)

type location struct{ kind, ns, name string }
type document struct {
	source     *k8s.DependencyGraph
	nodes      []block
	request    int
	page, body string
	links      []location
}

func (d *document) addLink(kind, ns, name string) {
	l := location{kind, ns, name}
	if name != "" && !slices.Contains(d.links, l) {
		d.links = append(d.links, l)
	}
}
func (m *model) navigate(l location) tea.Cmd {
	m.namespace = l.ns
	if m.namespace == "" {
		m.namespace = "default"
	}
	m.filter = ""
	cmd := m.open(l.kind)
	m.target = l.name
	return cmd
}
func (m *model) follow() tea.Cmd {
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
		if p, ok := r.object.(*v1.Pod); ok {
			doc.pod(p, r)
			m.links = doc.links
			m.body = doc.body
		} else {
			m.body = r.name + "\n" + r.ns + "\n" + r.detail
			if obj, ok := r.object.(map[string]any); ok {
				m.body += "\n\nMetadata\n" + asYAML(obj["metadata"])
				if obj["status"] != nil {
					m.body += "\nStatus\n" + asYAML(obj["status"])
				}
			}
		}
	}
	return nil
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
func (d *document) pod(p *v1.Pod, r row) {
	var b strings.Builder
	line := func(format string, a ...any) { fmt.Fprintf(&b, format+"\n", a...) }
	switch d.page {
	case "Details":
		line("-- POD   %s / %s", r.ns, r.name)
		for _, f := range r.fields {
			line("  %-18s %s", f.title, f.value)
		}
		line("  %-18s %s", "Service account", p.Spec.ServiceAccountName)
		line("  %-18s %s", "QoS", p.Status.QOSClass)
		d.addLink("ServiceAccounts", r.ns, p.Spec.ServiceAccountName)
		for _, o := range p.OwnerReferences {
			line("  %-18s %s/%s", "Owner", o.Kind, o.Name)
			if _, ok := known[o.Kind+"s"]; ok {
				d.addLink(o.Kind+"s", r.ns, o.Name)
			}
		}
		line("\n-- CONDITIONS")
		for _, c := range p.Status.Conditions {
			line("  %-29s %-6s %s %s", c.Type, c.Status, c.Reason, c.Message)
		}
		line("\n-- LABELS\n%s\n\n-- ANNOTATIONS\n%s", alignedMap(p.Labels), alignedMap(p.Annotations))
	case "Volumes":
		for _, v := range p.Spec.Volumes {
			line("%s\n%s", v.Name, asYAML(v.VolumeSource))
			if ref := v.PersistentVolumeClaim; ref != nil {
				d.addLink("PVCs", r.ns, ref.ClaimName)
			}
			if ref := v.ConfigMap; ref != nil {
				d.addLink("ConfigMaps", r.ns, ref.Name)
			}
			if ref := v.Secret; ref != nil {
				d.addLink("Secrets", r.ns, ref.SecretName)
			}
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
				line("-- %s / %s", strings.ToUpper(label), c.Name)
				if d.page == "Environment" {
					for _, v := range c.Env {
						value := v.Value
						if src := v.ValueFrom; src != nil {
							value = strings.TrimSpace(asYAML(src))
							if s := src.SecretKeyRef; s != nil {
								value = "Secret " + s.Name + "/" + s.Key + " (masked)"
								d.addLink("Secrets", r.ns, s.Name)
							}
							if cm := src.ConfigMapKeyRef; cm != nil {
								value = "ConfigMap " + cm.Name + "/" + cm.Key
								d.addLink("ConfigMaps", r.ns, cm.Name)
							}
						}
						line("  %-25s  %s", v.Name, value)
					}
					for _, ref := range c.EnvFrom {
						if s := ref.SecretRef; s != nil {
							line("  %s* from Secret %s (masked)", ref.Prefix, s.Name)
							d.addLink("Secrets", r.ns, s.Name)
						}
						if cm := ref.ConfigMapRef; cm != nil {
							line("  %s* from ConfigMap %s", ref.Prefix, cm.Name)
							d.addLink("ConfigMaps", r.ns, cm.Name)
						}
					}
				} else {
					for _, s := range group.status {
						if s.Name != c.Name {
							continue
						}
						line("  %s   ready=%t   restarts=%d", state(s.State), s.Ready, s.RestartCount)
						if t := s.LastTerminationState.Terminated; t != nil {
							line("  Previous: %s (exit %d) %s", t.Reason, t.ExitCode, t.Message)
						}
					}
					line("%s", containerTable(c, r))
				}
				line("")
			}
		}
	}
	d.body = b.String()
	if d.body == "" {
		d.body = "None"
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

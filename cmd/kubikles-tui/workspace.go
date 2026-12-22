package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/rest"
	"kubikles/pkg/issuedetector"
	"kubikles/pkg/k8s"
)

type workspace struct {
	client                                           *k8s.Client
	api                                              *rest.RESTClient
	custom                                           map[string]resource
	sections                                         []section
	samples                                          []sample
	lastNS, metricScope                              string
	autoScope                                        bool
	cluster, namespace, kind, filter, sort, name, ns string
	reverse                                          bool
}

func (m model) workspace() workspace {
	w := workspace{client: m.client, api: m.api, custom: m.custom, sections: m.sections, samples: m.samples, lastNS: m.lastNS, metricScope: m.metricScope, autoScope: m.autoScope, cluster: m.cluster, namespace: m.namespace, kind: m.kind, filter: m.filter, sort: m.sortCol, reverse: m.reverse}
	if len(m.rows) > 0 {
		w.name = m.rows[m.selected].name
		w.ns = m.rows[m.selected].ns
	}
	return w
}
func (m *model) tabCommand(key string) tea.Cmd {
	if m.writing {
		m.notice = "Wait for the active request"
		return nil
	}
	if len(m.workspaces) == 0 {
		m.workspaces = []workspace{m.workspace()}
	}
	m.workspaces[m.active] = m.workspace()
	target := m.active
	switch key {
	case "new":
		copyTab := m.workspace()
		copyTab.samples = slices.Clone(copyTab.samples)
		m.workspaces = append(m.workspaces, copyTab)
		m.samples = copyTab.samples
		m.active = len(m.workspaces) - 1
		m.history = nil
		return m.picker("Resource")
	case "next":
		target = (target + 1) % len(m.workspaces)
	case "close":
		if len(m.workspaces) == 1 {
			m.notice = "Only one tab open"
			return nil
		}
		m.workspaces = slices.Delete(m.workspaces, target, target+1)
		target = min(target, len(m.workspaces)-1)
	case "tabs":
		d := dialog{kind: "tabs", title: "Working tabs", list: true, index: m.active, accept: "Switch"}
		for i, w := range m.workspaces {
			d.items = append(d.items, option{fmt.Sprintf("%d  %s / %s / %s  %s", i+1, w.cluster, w.namespace, w.kind, w.filter), strconv.Itoa(i)})
		}
		m.push(d)
		return nil
	default:
		target, _ = strconv.Atoi(key)
	}
	w := m.workspaces[target]
	m.client, m.api, m.cluster = w.client, w.api, w.cluster
	m.custom, m.sections = w.custom, w.sections
	m.samples, m.lastNS, m.metricScope, m.autoScope = w.samples, w.lastNS, w.metricScope, w.autoScope
	m.notice = ""
	m.active = target
	m.namespace = w.namespace
	m.history = nil
	cmd := m.open(w.kind)
	m.filter, m.sortCol, m.reverse, m.target, m.targetNS = w.filter, w.sort, w.reverse, w.name, w.ns
	if m.client != nil && m.custom == nil {
		return tea.Batch(cmd, m.discover)
	}
	return cmd
}
func (m *model) toolPage(name string) tea.Cmd {
	snapshot := *m
	return m.reportPage(name, func(ctx context.Context) string { return snapshot.report(ctx, name) })
}
func (m *model) reportPage(name string, render func(context.Context) string) tea.Cmd {
	if m.loading {
		m.notice = "Wait for the resource list to load"
		return nil
	}
	m.request++
	m.refreshing = false
	m.offset = 0
	m.links = nil
	m.search = ""
	m.page = name
	m.body = "Loading..."
	m.tab = -1
	doc := document{request: m.request, page: name}
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		doc.body = render(ctx)
		return doc
	}
}
func (m model) report(ctx context.Context, name string) string {
	if name == "Timeline" {
		return m.timeline()
	}
	if name == "Cluster capacity" {
		return m.clusterCapacity()
	}
	if name == "Prometheus history" {
		return m.podHistory(ctx)
	}
	if m.client == nil {
		return "DEMO / " + name + " requires a live context"
	}
	switch name {
	case "Issues":
		request := issuedetector.ScanRequest{ClusterWide: m.namespace == "*"}
		if !request.ClusterWide {
			request.Namespaces = []string{m.namespace}
		}
		result, err := issuedetector.NewScanEngine("", nil).RunScan(ctx, m.client, request)
		if err != nil {
			return err.Error()
		}
		var b strings.Builder
		fmt.Fprintf(&b, "%d findings / %d rules\n", len(result.Findings), result.RulesRun)
		for _, problem := range result.Errors {
			fmt.Fprintln(&b, problem)
		}
		for _, f := range result.Findings {
			fmt.Fprintf(&b, "\n[%s] %s   %s/%s/%s\n%s\n%s\n", f.Severity, f.RuleID, f.Resource.Namespace, f.Resource.Kind, f.Resource.Name, f.Description, f.SuggestedFix)
		}
		return b.String()
	case "Permissions":
		if m.namespace == "*" {
			return "Choose one namespace to inspect permissions."
		}
		return runReport(ctx, "kubectl", "--context", m.cluster, "-n", m.namespace, "auth", "can-i", "--list")
	default:
		r := m.rows[m.selected]
		args := []string{"--kube-context", m.cluster, "--namespace", r.ns}
		if name == "History" {
			args = append(args, "history", r.name)
		} else {
			args = append(args, "get", strings.ToLower(name), r.name)
		}
		return runReport(ctx, "helm", args...)
	}
}
func runReport(ctx context.Context, bin string, args ...string) string {
	out, err := exec.CommandContext(ctx, bin, args...).CombinedOutput()
	if err != nil {
		return err.Error() + "\n" + string(out)
	}
	return string(out)
}

func (m *model) globalSearch() tea.Cmd {
	m.push(dialog{kind: "global", title: "Find a resource / " + m.namespace, fields: []control{entry("Name", "")}, list: true, loading: true, accept: "Open", hint: "Searching names across resource types..."})
	id := m.sequence
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	m.topDialog().cancel = cancel
	snapshot := *m
	return func() tea.Msg {
		defer cancel()
		result := pickerResult{id: id}
		skipped := 0
		kinds := []string{}
		for _, g := range groups {
			for _, k := range g.items {
				if known[k].plural != "" {
					kinds = append(kinds, k)
				}
			}
		}
		for _, s := range snapshot.sections {
			kinds = append(kinds, s.items...)
		}
		for _, k := range kinds {
			if ctx.Err() != nil || len(result.options) >= 10000 {
				result.err = fmt.Errorf("Partial results: time or size limit reached")
				break
			}
			if snapshot.client == nil {
				for _, r := range snapshot.all {
					result.options = append(result.options, searchOption(snapshot.kind, r.ns, r.name))
				}
				break
			}
			d := known[k]
			if custom, ok := snapshot.custom[k]; ok {
				d = custom
			}
			ns := snapshot.namespace
			if ns == "*" {
				ns = ""
			}
			token := ""
			for {
				req := snapshot.api.Get().AbsPath(d.path(ns)).SetHeader("Accept", "application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1").Param("limit", "500")
				if token != "" {
					req.Param("continue", token)
				}
				raw, err := req.DoRaw(ctx)
				var page meta.PartialObjectMetadataList
				if err != nil || json.Unmarshal(raw, &page) != nil {
					skipped++
					break
				}
				for _, obj := range page.Items {
					result.options = append(result.options, searchOption(k, obj.Namespace, obj.Name))
				}
				if page.Continue == "" || page.Continue == token || len(result.options) >= 10000 {
					break
				}
				token = page.Continue
			}
		}
		if skipped > 0 && result.err == nil {
			result.err = fmt.Errorf("%d resource types unavailable", skipped)
		}
		return result
	}
}
func searchOption(kind, ns, name string) option {
	return option{kind + "  " + ns + "/" + name, kind + "/" + ns + "/" + name}
}

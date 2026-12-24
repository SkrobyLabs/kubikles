package main

import (
	"cmp"
	"fmt"
	"slices"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"kubikles/pkg/k8s"
)

type field struct{ title, value string }
type row struct {
	cpuMillis, memoryBytes   int64
	usage                    map[string]usage
	name, ns, status, detail string
	object                   any
	containers               []string
	fields                   []field
	unhealthy                bool
}

func (r row) id() string { return r.ns + "/" + r.name }

type result struct {
	request int
	rows    []row
	err     error
}
type logs struct {
	request int
	text    string
	err     error
}
type pulse struct{ id int }

func (m model) timer() tea.Cmd {
	if m.interval <= 0 {
		return nil
	}
	id := m.tickID
	return tea.Tick(m.interval, func(time.Time) tea.Msg { return pulse{id} })
}
func (m model) fetch() tea.Cmd {
	return func() tea.Msg {
		rows, err := m.list()
		return result{m.request, rows, err}
	}
}
func (m model) list() ([]row, error) {
	ns := m.namespace
	if ns == "*" {
		ns = ""
	}
	var rows []row
	if m.kind == "Contexts" {
		names := []string{"DEMO", "DEMO-2"}
		if m.client != nil {
			var err error
			names, err = m.client.ListContexts()
			if err != nil {
				return nil, err
			}
		}
		slices.Sort(names)
		for _, name := range names {
			if name == k8s.DebugClusterContextName {
				continue
			}
			mark := ""
			if name == m.cluster {
				mark = "Current"
			}
			rows = append(rows, row{name: name, status: mark, detail: "Enter to switch context for this session", fields: []field{{"Status", mark}}})
		}
		return rows, nil
	}
	if m.client == nil {
		if ns == "" {
			ns = "default"
		}
		for i := 1; i <= 40; i++ {
			if m.kind == "Pods" {
				p := samplePod(i, ns)
				if m.namespace == "*" && i%2 == 0 {
					p.Namespace = "system"
				}
				rows = append(rows, podRow(p, map[string]usage{p.Namespace + "/" + p.Name: {cpu: 43, mem: 384 << 20}}, time.Now()))
				continue
			}
			title := strings.TrimSuffix(m.title(m.kind), "s")
			name := fmt.Sprintf("%s-%02d", strings.ToLower(title), i)
			if m.kind == "Secrets" && i == 1 {
				name = "credentials"
			}
			if m.kind == "ConfigMaps" && i == 1 {
				name = "settings"
			}
			status := "Ready"
			if m.kind == "Secrets" {
				status = "Masked"
			}
			if m.kind == "Deployments" {
				status = "3/3 ready"
			}
			if m.kind == "Nodes" {
				ns = ""
				if i == 1 {
					name = "node-a"
				}
			}
			obj := sampleResource(m.kind, title, ns, name)
			rows = append(rows, row{name: name, ns: ns, status: status, fields: []field{{"Status", status}}, detail: "Sample resource / " + ns, object: obj})
		}
		return rows, nil
	}
	if m.kind != "Pods" {
		return m.table(ns)
	}
	items, err := m.client.ListPods(ns)
	if err != nil {
		return nil, err
	}
	var samples map[string]usage
	if len(items) > 0 {
		samples = m.metrics(ns)
	}
	now := time.Now()
	for i := range items {
		p := &items[i]
		if p.Namespace == "" {
			p.Namespace = ns
		}
		p.Kind, p.APIVersion = "Pod", "v1"
		rows = append(rows, podRow(p, samples, now))
	}
	return rows, nil
}
func (m *model) switchContext(name string) tea.Cmd {
	if m.writing {
		m.notice = "Wait for the active request"
		return nil
	}
	if m.client != nil {
		client, err := k8s.NewCLIClient(name)
		if err != nil {
			m.notice = err.Error()
			return nil
		}
		api, err := newAPI(client)
		if err != nil {
			m.notice = err.Error()
			return nil
		}
		m.client, m.api = client, api
	}
	m.samples = nil
	m.filter, m.sortCol, m.metricScope = "", "", ""
	m.reverse = false
	m.cluster = name
	if m.client != nil {
		m.restoreScope()
	}
	m.custom = nil
	m.sections = nil
	m.cursor = 0
	m.history = nil
	return tea.Batch(m.open("Pods"), m.discover)
}
func (m *model) loadLogs() tea.Cmd {
	r := m.rows[m.selected]
	container := r.containers[m.container]
	m.stopFeed()
	m.logView.raw = ""
	m.logView.copyText = ""
	m.logView.styled = nil
	m.logView.older = false
	m.logView.hold = false
	pairs, problem := m.targets()
	if problem != nil {
		m.notice = problem.Error()
		m.page = ""
		return nil
	}
	m.refreshing = false
	m.page = "Logs / " + container
	if len(pairs) > 0 {
		m.page = fmt.Sprintf("Logs / %d selected pods", len(pairs))
	}
	if m.previous {
		m.page += " (previous)"
	}
	m.body = "Loading..."
	m.offset = 0
	m.request++
	id, client := m.request, m.client
	previous, times := m.previous, true
	return func() tea.Msg {
		if client == nil {
			return logs{id, strings.Repeat(container+" | \x1b[32mINFO\x1b[0m sample request completed\n", 40), nil}
		}
		if len(pairs) > 0 {
			text, err := client.GetAllPodsLogs(r.ns, pairs, false, true, previous, "")
			return logs{id, text, err}
		}
		text, err := client.GetPodLogs(r.ns, r.name, container, times, previous, "")
		return logs{id, text, err}
	}
}
func (m *model) refresh() tea.Cmd {
	if m.loading || m.refreshing {
		return nil
	}
	m.refreshing = true
	m.request++
	return m.fetch()
}
func (m *model) accept(e result) {
	if e.request != m.request {
		return
	}
	wasRefresh := m.refreshing
	m.loading, m.refreshing = false, false
	if wasRefresh && (m.page != "" && m.page != "Metrics" || len(m.dialogs) > 0) {
		return
	}
	if e.err != nil {
		m.problem = e.err.Error()
		return
	}
	m.problem = ""
	m.all = e.rows
	m.samplePods()
	m.applyFilter()
	if m.target != "" {
		found := false
		for i, r := range m.rows {
			if r.name == m.target && (m.targetNS == "" || m.targetNS == r.ns) {
				m.selected = i
				found = true
				break
			}
		}
		if !found {
			m.notice = m.target + " not found"
		}
		m.target = ""
		m.targetNS = ""
	}
}
func (m *model) applyFilter() {
	id := ""
	if len(m.rows) > 0 {
		id = m.rows[m.selected].id()
	}
	m.rows = make([]row, 0, len(m.all))
	m.unhealthy = 0
	needle := strings.ToLower(m.filter)
	for _, r := range m.all {
		if needle == "" || strings.Contains(strings.ToLower(r.id()+" "+r.status+" "+r.detail), needle) {
			m.rows = append(m.rows, r)
			if r.unhealthy {
				m.unhealthy++
			}
		}
	}
	if m.sortCol != "" {
		slices.SortStableFunc(m.rows, func(a, b row) int {
			order := compare(a, b, m.sortCol)
			if m.reverse {
				order = -order
			}
			return cmp.Or(order, strings.Compare(a.id(), b.id()))
		})
	}
	m.selected = clamp(m.selected, len(m.rows))
	for i, r := range m.rows {
		if r.id() == id {
			m.selected = i
			break
		}
	}
}

func sampleResource(kind, title, ns, name string) map[string]any {
	type object = map[string]any
	o := object{"kind": title, "metadata": map[string]string{"name": name, "namespace": ns}}
	labels := object{"app": "worker"}
	switch kind {
	case "Deployments", "StatefulSets", "ReplicaSets", "DaemonSets", "Jobs", "CronJobs":
		template := object{"spec": object{"containers": []object{{"name": "worker", "image": "example/worker:1.0"}}}}
		spec := object{"template": template, "selector": object{"matchLabels": labels}}
		o["spec"] = spec
		switch kind {
		case "Deployments", "StatefulSets", "ReplicaSets":
			spec["replicas"] = 3
			o["status"] = object{"replicas": 3, "availableReplicas": 3, "updatedReplicas": 3, "readyReplicas": 3}
			if kind == "Deployments" {
				spec["strategy"] = object{"type": "RollingUpdate"}
			}
			if kind == "StatefulSets" {
				spec["serviceName"] = "service-01"
				spec["updateStrategy"] = object{"type": "RollingUpdate"}
			}
		case "DaemonSets":
			spec["updateStrategy"] = object{"type": "RollingUpdate"}
			o["status"] = object{"desiredNumberScheduled": 3, "numberReady": 3, "updatedNumberScheduled": 3}
		case "Jobs":
			spec["completions"] = 2
			o["status"] = object{"active": 1, "succeeded": 1}
		case "CronJobs":
			o["spec"] = object{"schedule": "*/15 * * * *", "concurrencyPolicy": "Forbid", "jobTemplate": object{"spec": spec}}
			o["status"] = object{"active": []object{{"name": "job-01"}}}
		}
	case "Services":
		o["spec"] = object{"type": "ClusterIP", "clusterIP": "10.96.0.12", "selector": labels, "ports": []object{{"name": "http", "port": 80, "protocol": "TCP", "targetPort": 8080}}}
	case "Ingresses":
		o["kind"] = "Ingress"
		o["spec"] = object{"rules": []object{{"host": "worker.example.org", "http": object{"paths": []object{{"path": "/", "pathType": "Prefix", "backend": object{"service": object{"name": "service-01", "port": object{"number": 80}}}}}}}}, "tls": []object{{"secretName": "credentials", "hosts": []string{"worker.example.org"}}}}
	case "Nodes":
		o["status"] = object{"conditions": []object{{"type": "Ready", "status": "True"}, {"type": "MemoryPressure", "status": "False"}}, "capacity": object{"cpu": "4", "memory": "16Gi"}, "allocatable": object{"cpu": "3800m", "memory": "15Gi"}, "nodeInfo": object{"architecture": "arm64", "osImage": "Linux"}}
	}
	return o
}

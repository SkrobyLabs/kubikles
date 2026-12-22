package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"k8s.io/apimachinery/pkg/types"
)

type workloadChange struct {
	action, cluster, kind, namespace, name, uid, version string
	replicas                                             int
}
type changeResult struct {
	change workloadChange
	err    error
}

func (m *model) workloadDialog(action string) {
	if m.writing {
		m.topDialog().problem = "Another change is pending"
		return
	}
	if len(m.rows) == 0 || m.client != nil && !m.allowWrites {
		return
	}
	r := m.rows[m.selected]
	obj, _ := r.object.(map[string]any)
	metadata, _ := obj["metadata"].(map[string]any)
	uid, _ := metadata["uid"].(string)
	version, _ := metadata["resourceVersion"].(string)
	change := workloadChange{action: action, cluster: m.cluster, kind: m.kind, namespace: r.ns, name: r.name, uid: uid, version: version}
	d := dialog{kind: action, change: change, title: "Scale " + m.kind, accept: "Review", hint: "Replicas 0-100   Check disruption budgets first"}
	if action == "scale" {
		spec, _ := obj["spec"].(map[string]any)
		count := fmt.Sprint(spec["replicas"])
		if m.client == nil {
			count = "3"
		}
		d.fields = []control{entry("Replicas", count)}
	} else {
		d.title = "Restart rollout"
		d.hint = "Review the workload before restarting its pods"
	}
	d.lines = []string{m.cluster, r.id()}
	m.push(d)
}
func (m *model) submitWorkload() tea.Cmd {
	d := m.topDialog()
	c := d.change
	if m.client != nil && !m.allowWrites {
		d.problem = "Read-only session"
		return nil
	}
	if d.kind != "confirm" {
		action := "Restart rollout"
		if c.action == "scale" {
			n, err := strconv.Atoi(d.fields[0].text)
			if err != nil || n < 0 || n > 100 {
				d.problem = "Replicas must be a whole number from 0 to 100"
				return nil
			}
			c.replicas = n
			action = fmt.Sprintf("Scale to %d replicas", n)
		}
		if m.client == nil {
			action = "Demo / " + action
		}
		m.push(dialog{kind: "confirm", title: action, accept: "Confirm", focus: 1, change: c, lines: []string{c.cluster, c.kind + " / " + c.namespace, c.name}, hint: "Tab to Confirm   Esc back"})
		return nil
	}
	if c.cluster != m.cluster || c.kind != m.kind || len(m.rows) == 0 || m.rows[m.selected].id() != c.namespace+"/"+c.name {
		d.problem = "Selection changed. Close the dialog and retry."
		return nil
	}
	m.dialogs = nil
	if m.client == nil {
		m.notice = "Demo / no cluster changes"
		if c.action == "scale" {
			for i := range m.all {
				if m.all[i].id() == c.namespace+"/"+c.name {
					m.all[i].status = fmt.Sprintf("%d/%d ready", c.replicas, c.replicas)
					m.all[i].fields = []field{{"Status", m.all[i].status}}
				}
			}
			m.applyFilter()
		}
		return nil
	}
	api := m.api
	m.writing = true
	m.notice = "Applying change to " + c.name + "..."
	return func() tea.Msg {
		patch, err := c.patch()
		if err == nil {
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			_, err = api.Patch(types.MergePatchType).AbsPath(known[c.kind].path(c.namespace), c.name).Body(patch).DoRaw(ctx)
		}
		return changeResult{c, err}
	}
}
func (c workloadChange) patch() ([]byte, error) {
	if c.uid == "" || c.version == "" || c.namespace == "" || c.name == "" {
		return nil, fmt.Errorf("missing workload identity, refresh first")
	}
	// Include the snapshot version so the API rejects changes after a refresh or replacement.
	var spec map[string]any
	switch {
	case c.action == "scale" && (c.kind == "Deployments" || c.kind == "StatefulSets" || c.kind == "ReplicaSets") && c.replicas >= 0 && c.replicas <= 100:
		spec = map[string]any{"replicas": c.replicas}
	case c.action == "restart" && (c.kind == "Deployments" || c.kind == "StatefulSets" || c.kind == "DaemonSets"):
		annotations := map[string]string{"kubectl.kubernetes.io/restartedAt": time.Now().UTC().Format(time.RFC3339)}
		spec = map[string]any{"template": map[string]any{"metadata": map[string]any{"annotations": annotations}}}
	default:
		return nil, fmt.Errorf("unsupported workload action")
	}
	return json.Marshal(map[string]any{"metadata": map[string]string{"uid": c.uid, "resourceVersion": c.version}, "spec": spec})
}

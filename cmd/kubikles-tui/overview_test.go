package main

import (
	"encoding/json"
	tea "github.com/charmbracelet/bubbletea"
	v1 "k8s.io/api/core/v1"
	"strings"
	"testing"
	"time"
)

func TestOverviewReflowAndJump(t *testing.T) {
	m := demoModel()
	m.width = 140
	keys(m, "enter")
	if !strings.Contains(m.body, "| -- PLACEMENT") || !strings.Contains(m.body, "75% limit 512Mi") {
		t.Fatal(m.body)
	}
	keys(m, "]")
	send(m, tea.WindowSizeMsg{Width: 60, Height: 15})
	if strings.Contains(m.body, "| -- PLACEMENT") || m.values.decor[m.values.selected].target.name != "node-a" {
		t.Fatal("reflow lost node selection")
	}
	keys(m, "enter")
	if m.kind != "Nodes" || m.rows[m.selected].name != "node-a" {
		t.Fatal("failed to follow node")
	}
	keys(m, "esc")
	if m.kind != "Pods" || m.rows[m.selected].name != "pod-01" {
		t.Fatal("lost origin")
	}
}
func TestPodBudgetRequiresCompleteConcurrentLimits(t *testing.T) {
	p := samplePod(1, "ns")
	p.Spec.InitContainers = []v1.Container{{Name: "init"}}
	if n, _ := podBudget(p, v1.ResourceCPU); n != 500 {
		t.Fatal(n)
	}
	always := v1.ContainerRestartPolicyAlways
	p.Spec.InitContainers[0].RestartPolicy = &always
	if n, _ := podBudget(p, v1.ResourceCPU); n != 0 {
		t.Fatal("partial sidecar budget", n)
	}
	var b inspectorText
	b.podOverview(p, podRow(p, nil, time.Now()))
	if !strings.Contains(b.String(), "No sample") || strings.Contains(b.String(), "%") {
		t.Fatal(b.String())
	}
}
func TestEnvironmentReferenceMarker(t *testing.T) {
	m := demoModel()
	m.height = 32
	keys(m, "down", "down", "enter", "right", "right")
	if len(m.values.fields) != 3 {
		t.Fatal(m.body)
	}
	for i, style := range []string{"32", "33", "36"} {
		if m.values.decor[i].style != style {
			t.Fatal("incorrect source style", i)
		}
	}
	p := m.values.parts[2][0]
	send(m, tea.MouseMsg{Button: tea.MouseButtonLeft, Action: tea.MouseActionPress, X: p.left - 1, Y: p.line + 2})
	if m.kind != "ConfigMaps" || m.rows[m.selected].name != "settings" {
		t.Fatal("marker did not follow ConfigMap")
	}
}
func TestResourceSummaries(t *testing.T) {
	for kind, expect := range map[string][]string{
		"Deployments":  {"-- REPLICAS", "RollingUpdate", "app=worker"},
		"StatefulSets": {"RollingUpdate", "> service-01"},
		"ReplicaSets":  {"-- REPLICAS", "example/worker:1.0"},
		"DaemonSets":   {"-- NODES", "Misscheduled"},
		"Jobs":         {"Completions", "Succeeded"},
		"CronJobs":     {"*/15 * * * *", "> job-01"},
		"Services":     {"10.96.0.12", "80/TCP", "8080", "> service-01"},
		"Ingresses":    {"worker.example.org", "> service-01", "> credentials"},
		"Nodes":        {"MemoryPressure", "3800m / 4", "15Gi / 16Gi"},
	} {
		t.Run(kind, func(t *testing.T) {
			m := demoModel()
			send(m, m.open(kind)())
			keys(m, "enter")
			for _, want := range expect {
				if !strings.Contains(m.body, want) {
					t.Fatalf("missing %q in %s", want, m.body)
				}
			}
			if kind == "Nodes" {
				for i, f := range m.values.fields {
					if m.body[f.start:f.end] == "False" && m.values.decor[i].style == good {
						return
					}
				}
				t.Fatal("absence of pressure should be healthy")
			}
		})
	}
}

func TestWorkloadDetails(t *testing.T) {
	for _, tc := range []struct{ kind, data, value, target string }{
		{"StatefulSets", `{"spec":{"serviceName":"peers"},"status":{"updateRevision":"db-42"}}`, "db-42", "peers"},
		{"DaemonSets", `{"spec":{},"status":{"numberMisscheduled":7}}`, "7", ""},
		{"ReplicaSets", `{"spec":{"replicas":0,"template":{"spec":{"containers":[{"name":"api","image":"registry/team/api:v2"}]}}}}`, "registry/team/api:v2", ""},
		{"Jobs", `{"spec":{},"status":{"conditions":[{"type":"Failed","status":"True","reason":"BackoffLimitExceeded"}]}}`, "BackoffLimitExceeded", ""},
		{"CronJobs", `{"spec":{"schedule":"*/5 * * * *"},"status":{"active":[{"name":"sync-1"}]}}`, "*/5 * * * *", "sync-1"},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			var obj map[string]any
			if err := json.Unmarshal([]byte(tc.data), &obj); err != nil {
				t.Fatal(err)
			}
			for _, width := range []int{55, 140} {
				b := inspectorText{width: width}
				if !b.resourceOverview(tc.kind, row{object: obj, ns: "team"}) {
					t.Fatal("missing overview")
				}
				found, linked := false, tc.target == ""
				for i, f := range b.fields {
					found = found || b.String()[f.start:f.end] == tc.value
					if link := b.decor[i].target; link.name == tc.target && link.ns == "team" {
						linked = true
					}
				}
				if !found || !linked {
					t.Fatalf("width %d missing copy value %q or link %q in %s", width, tc.value, tc.target, b.String())
				}
			}
		})
	}
}

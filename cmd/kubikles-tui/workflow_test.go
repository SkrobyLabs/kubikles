package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"
	auth "k8s.io/api/authorization/v1"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"kubikles/pkg/k8s"
)

func TestCapacityTotalsAndHistoryGaps(t *testing.T) {
	data := capacityReport([]k8s.NodeMetrics{{CPUCapacity: 1000, CPURequested: 400, CPUUsage: 300, MemoryUsage: 1 << 30, MemCapacity: 2 << 30}, {CPUCapacity: 3000, CPURequested: 1100, CPUUsage: 700, MemCapacity: 6 << 30}})
	plain := strings.Join(strings.Fields(data), " ")
	if !strings.Contains(plain, "CPU m 1000 1500 4000 25.0%") || !strings.Contains(plain, "RAM MiB 1024 0 8192 12.5%") {
		t.Fatal(data)
	}
	start := time.Unix(1600000000, 0)
	points := []k8s.MetricsDataPoint{{Timestamp: start.UnixMilli(), Value: 10}, {Timestamp: start.UnixMilli() + 1, Value: 2}, {Timestamp: start.UnixMilli() + 3000, Value: 0}}
	got := historyChart(points, start, start.Add(3*time.Second), 3, 1)
	if !strings.Contains(got, "10 |#? ") {
		t.Fatal(got)
	}
}

func TestTabRestoresClusterClientAndDiscardsLateRows(t *testing.T) {
	m := demoModel()
	m.cluster = "first"
	m.client = &k8s.Client{}
	m.api = &rest.RESTClient{}
	client, api := m.client, m.api
	m.custom = map[string]resource{"cr:first": {title: "First"}}
	m.tabCommand("new")
	m.dialogs = nil
	m.cluster = "second"
	m.client = &k8s.Client{}
	m.api = &rest.RESTClient{}
	m.namespace = "two"
	m.custom = map[string]resource{"cr:second": {title: "Second"}}
	stale := result{request: m.request, rows: []row{{name: "other cluster"}}}
	m.tabCommand("next")
	send(m, stale)
	if m.cluster != "first" || m.client != client || m.api != api || m.custom["cr:first"].title != "First" || len(m.rows) > 0 || m.namespace != "default" {
		t.Fatal("tab leaked cluster state")
	}
	m.tabCommand("next")
	if m.cluster != "second" || m.client == client || m.namespace != "two" || m.custom["cr:second"].title != "Second" {
		t.Fatal("second tab lost its connection")
	}
}

func TestAccessUsesSelfReviewAndHandlesEvaluationError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var obj auth.SelfSubjectAccessReview
		if r.Method != "POST" || r.URL.Path != "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews" || json.NewDecoder(r.Body).Decode(&obj) != nil || obj.Spec.ResourceAttributes == nil {
			t.Error("unexpected review")
			return
		}
		a := obj.Spec.ResourceAttributes
		if a.Verb != "get" || a.Resource != "pods" || a.Subresource != "log" || a.Namespace != "default" {
			t.Error(a)
		}
		fmt.Fprint(w, "{\"status\":{\"evaluationError\":\"unavailable\"}}")
	}))
	defer server.Close()
	m := demoModel()
	api, err := rest.UnversionedRESTClientFor(&rest.Config{Host: server.URL, ContentConfig: rest.ContentConfig{NegotiatedSerializer: scheme.Codecs.WithoutConversion()}})
	if err != nil {
		t.Fatal(err)
	}
	m.api = api
	keys(m, "A")
	m.topDialog().fields[1] = entry("Resource", "pods/log")
	keys(m, "enter")
	if !strings.Contains(m.body, "Unknown") || !strings.Contains(m.body, "unavailable") {
		t.Fatal(m.body)
	}
}

func fakeTool(t *testing.T, bin, script string) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, bin), []byte("#!/bin/sh\n"+script+"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	output := filepath.Join(dir, "calls")
	t.Setenv("OUT", output)
	t.Setenv("PATH", dir)
	return output
}

func TestHelmChecksRevisionAndRequiresTypedConfirmation(t *testing.T) {
	output := fakeTool(t, "helm", "echo \"$*\" >> \"$OUT\"\nif [ \"$5\" = history ]; then echo \"[{\\\"revision\\\":$REV}]\"; fi\nif [ \"$5\" = get ]; then echo \"image: api-$9\"; fi")
	m := demoModel()
	m.client = &k8s.Client{}
	m.kind = "Releases"
	m.rows = []row{{name: "api", ns: "team", fields: []field{{"Revision", "3"}}}}
	m.releaseDialog("Rollback")
	if m.submitRelease() != nil || len(m.dialogs) != 1 {
		t.Fatal("read-only rollback")
	}
	m.allowWrites = true
	m.submitRelease()
	d := m.topDialog()
	if d.kind != "releaseConfirm" || d.focus != 2 {
		t.Fatal("unsafe confirmation")
	}
	d.focus = 1
	if m.submitRelease() != nil {
		t.Fatal("empty confirmation")
	}
	d.fields[0] = entry("Release name", "api")
	t.Setenv("REV", "4")
	result := m.submitRelease()().(releaseResult)
	if result.err == nil {
		t.Fatal("accepted a stale revision")
	}
	calls, _ := os.ReadFile(output)
	if strings.Contains(string(calls), "rollback") {
		t.Fatal("ran a stale rollback")
	}
	t.Setenv("REV", "3")
	p := result.plan
	if err := p.apply(context.Background()); err != nil {
		t.Fatal(err)
	}
	p.action = "Upgrade"
	p.first = "library/api"
	p.second = "2.4.1"
	if err := p.apply(context.Background()); err != nil {
		t.Fatal(err)
	}
	calls, _ = os.ReadFile(output)
	for _, op := range []string{"rollback api 2 --wait", "upgrade api library/api --version 2.4.1 --reuse-values --wait"} {
		if !strings.Contains(string(calls), "--kube-context DEMO --namespace team "+op) {
			t.Fatalf("missing %s in %s", op, calls)
		}
	}
	p.first, p.second = "2", "3"
	if diff := p.diff(context.Background()); !strings.Contains(diff, "-image: api-2") || !strings.Contains(diff, "+image: api-3") {
		t.Fatal(diff)
	}
}

func TestIngressChoiceAndForwardPersistence(t *testing.T) {
	var obj map[string]any
	if err := json.Unmarshal([]byte("{\"spec\":{\"rules\":[{\"host\":\"demo\",\"http\":{\"paths\":[{\"path\":\"/api\",\"backend\":{\"service\":{\"name\":\"api\",\"port\":{\"name\":\"http\"}}}}]}}]}}"), &obj); err != nil {
		t.Fatal(err)
	}
	opts := ingressOptions(row{object: obj})
	if len(opts) != 1 || opts[0].value != "services/api:http" || !strings.Contains(opts[0].label, "demo/api") {
		t.Fatal(opts)
	}
	m := demoModel()
	m.client = &k8s.Client{}
	m.path = filepath.Join(t.TempDir(), "test")
	f := forward{Cluster: m.cluster, Namespace: "default", Target: "services/api", Local: "1234", Remote: "http", Retry: true}
	if err := m.saveForward(f, false); err != nil {
		t.Fatal(err)
	}
	m.forwards = nil
	m.readForwards()
	if len(m.forwards) != 1 || m.forwards[0] != f {
		t.Fatal("profile not restored")
	}
	m.forwardList()
	send(m, tea.KeyMsg{Type: tea.KeyCtrlD})
	keys(m, "tab", "enter")
	m.readForwards()
	if len(m.forwards) != 0 {
		t.Fatal("profile not removed")
	}
	f.Target = "services/--bad"
	if f.validate() == nil {
		t.Fatal("accepted invalid service")
	}
}

func TestRetryStopsDuringBackoff(t *testing.T) {
	out := fakeTool(t, "kubectl", "echo try >> \"$OUT\"\nexit 1")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	m := demoModel()
	m.client = &k8s.Client{}
	m.allowWrites = true
	m.life = &lifetime{ctx: ctx}
	f := forward{Cluster: m.cluster, Namespace: "team", Target: "services/api", Remote: "80", Local: "8080", Retry: true}
	cmd, err := m.startForward(f)
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(4 * time.Second)
	for {
		data, _ := os.ReadFile(out)
		if strings.Count(string(data), "try") >= 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("no retry")
		}
		time.Sleep(20 * time.Millisecond)
	}
	m.tunnels[0].cancel()
	done := make(chan tea.Msg, 1)
	go func() { done <- cmd() }()
	select {
	case msg := <-done:
		send(m, msg)
	case <-time.After(time.Second):
		t.Fatal("retry ignored cancellation")
	}
	if len(m.tunnels) != 0 {
		t.Fatal("stopped tunnel remains")
	}
}

func TestThemesAndCompactDialogs(t *testing.T) {
	m := demoModel()
	m.height = 10
	m.width = 54
	classic := m.View()
	keys(m, "Y", "down", "enter")
	if m.theme != "Light" || m.View() == classic {
		t.Fatal("theme not applied")
	}
	for _, key := range []string{"A", "U", "E", "Y", "P"} {
		keys(m, key)
		rows := strings.Split(m.View(), "\n")
		if len(rows) != 10 {
			t.Fatalf("%s height %d", key, len(rows))
		}
		for _, row := range rows {
			if ansi.StringWidth(row) > 54 {
				t.Fatalf("%s overflow %s", key, row)
			}
		}
		keys(m, "esc")
	}
}

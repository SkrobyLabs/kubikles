package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"kubikles/pkg/k8s"
)

func TestLogDisplayAndClipboard(t *testing.T) {
	m := demoModel()
	keys(m, "l")
	m.logView = logView{raw: "2026-01-02T03:04:05Z \x1b[32mhello\x1b[0m\x1b[2J\x1b]52;c;payload\a\nskip\n", include: regexp.MustCompile("hello")}
	m.formatLog()
	got := strings.Join(m.logView.styled, "")
	if !strings.Contains(got, "\x1b[32mhello") || strings.Contains(got, "payload") || strings.Contains(got, "\x1b[2J") || m.logView.copyText != "2026-01-02 03:04:05.000 UTC hello" {
		t.Fatalf("display %q copy %q", got, m.logView.copyText)
	}
	keys(m, "x")
	if strings.Contains(strings.Join(m.logView.styled, ""), "[32m") {
		t.Fatal("plain toggle retained foreground")
	}
	m.logView = logView{raw: "{\"msg\":\"é\"}\nnoise", pretty: true, exclude: regexp.MustCompile("noise")}
	m.formatLog()
	if m.logView.copyText != "{\n  \"msg\": \"é\"\n}" {
		t.Fatalf("copy %q", m.logView.copyText)
	}
}

func TestStreamPauseResumeAndCancel(t *testing.T) {
	m := demoModel()
	keys(m, "l")
	cancelled := false
	f := &feed{request: m.request, cancel: func() { cancelled = true }}
	m.logView.live = f
	keys(m, "k")
	before := m.body
	m.receive(batch{source: f, lines: []string{"new line"}})
	if m.body != before {
		t.Fatal("viewport moved during hold")
	}
	keys(m, "end")
	if !strings.Contains(m.body, "new line") {
		t.Fatal("missing buffered line")
	}
	keys(m, "esc")
	if !cancelled || m.receive(batch{source: f, lines: []string{"stale"}}) != nil {
		t.Fatal("stream survived closing logs")
	}
}

func TestBlocksFoldResizeAndReturn(t *testing.T) {
	m := demoModel()
	keys(m, "d", " ")
	if len(m.graph.visible()) != 1 {
		t.Fatal("fold failed")
	}
	send(m, tea.WindowSizeMsg{Width: 5, Height: 5})
	send(m, tea.WindowSizeMsg{Width: 90, Height: 24})
	keys(m, "right", "t")
	if m.blocks() || !strings.Contains(m.View(), "Secret/credentials") {
		t.Fatal(m.View())
	}
	keys(m, "t")
	send(m, tea.MouseMsg{Button: tea.MouseButtonLeft, Action: tea.MouseActionPress, X: 10, Y: 9})
	if m.graph.cursor != 1 {
		t.Fatal("click missed first dependency")
	}
	keys(m, "enter")
	if m.kind != "Secrets" {
		t.Fatal(m.kind)
	}
	send(m, tea.WindowSizeMsg{Width: 110, Height: 24})
	keys(m, "esc")
	if m.kind != "Pods" || m.width != 110 || !m.blocks() || m.graph.cursor != 1 {
		t.Fatal("lost graph position or terminal resize")
	}
}

func TestScopeHeaderAndFallback(t *testing.T) {
	m := demoModel()
	m.cluster = strings.Repeat("c", 90)
	m.namespace = strings.Repeat("n", 60)
	for w := 54; w < 160; w++ {
		m.width = w
		bar := strings.Split(ansi.Strip(m.View()), "\n")[0]
		if len(bar) > w || !strings.Contains(bar, "Cluster") || !strings.Contains(bar, "nn") {
			t.Fatalf("%d %q", w, bar)
		}
	}
	for _, ns := range []string{"*", "chosen"} {
		m.namespace = ns
		m.autoScope = true
		cmd := m.update(result{request: m.request, err: apierrors.NewForbidden(schema.GroupResource{Resource: "pods"}, "", nil)})
		if ns == "*" && (m.namespace != "default" || cmd == nil) || ns == "chosen" && (m.namespace != ns || cmd != nil) {
			t.Fatalf("scope %s became %s", ns, m.namespace)
		}
	}
}

func TestWorkingTabsRestoreSelection(t *testing.T) {
	m := demoModel()
	keys(m, "down")
	id := m.rows[m.selected].id()
	m.tabCommand("new")
	keys(m, "esc", "2")
	send(m, m.tabCommand("next")())
	if m.kind != "Pods" || m.rows[m.selected].id() != id {
		t.Fatal("tab lost pod selection")
	}
	send(m, m.tabCommand("close")())
	if m.kind != "Deployments" || len(m.workspaces) != 1 {
		t.Fatal("closed wrong tab")
	}
}

func TestEditIdentityAndPrecision(t *testing.T) {
	original := "apiVersion: example.io/v1\nkind: Counter\nmetadata:\n  name: web\n  namespace: default\n  uid: abc\n  resourceVersion: \"42\"\nspec:\n  count: 9007199254740993\n"
	e := edited{op: mutation{verb: "edit", uid: "abc", version: "42", namespace: "default", name: "web"}, original: original, updated: original}
	op, err := validateEdit(e)
	if err != nil || !strings.Contains(string(op.body), "9007199254740993") {
		t.Fatalf("%s %v", op.body, err)
	}
	for _, key := range []string{"abc", "42", "default", "web", "Counter", "example.io"} {
		e.updated = strings.Replace(original, key, "different", 1)
		if _, err := validateEdit(e); err == nil {
			t.Errorf("accepted changed %s", key)
		}
	}
}

func TestDeleteRequiresExplicitConfirmationAndPreconditions(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var d meta.DeleteOptions
		if r.Method != "DELETE" || r.URL.Path != "/api/v1/namespaces/default/pods/web" || json.NewDecoder(r.Body).Decode(&d) != nil || d.Preconditions == nil || d.Preconditions.UID == nil || *d.Preconditions.UID != "abc" || d.Preconditions.ResourceVersion == nil || *d.Preconditions.ResourceVersion != "42" {
			t.Error("unsafe delete", r.URL, d)
		}
		w.WriteHeader(http.StatusConflict)
	}))
	defer server.Close()
	m := demoModel()
	m.client = &k8s.Client{}
	api, err := rest.UnversionedRESTClientFor(&rest.Config{Host: server.URL, ContentConfig: rest.ContentConfig{NegotiatedSerializer: scheme.Codecs.WithoutConversion()}})
	if err != nil {
		t.Fatal(err)
	}
	m.api = api
	m.push(dialog{ops: []mutation{{kind: "Pods", cluster: m.cluster, verb: "delete", namespace: "default", name: "web", uid: "abc", version: "42"}}, fields: []control{entry("Type DELETE", "")}})
	d := m.topDialog()
	if m.submitMutation() != nil {
		t.Fatal("read-only submitted")
	}
	m.allowWrites = true
	d.focus = d.buttons()
	if m.submitMutation() != nil {
		t.Fatal("empty confirmation submitted")
	}
	d.fields[0].text = "DELETE"
	result := m.submitMutation()().(mutationResult)
	if result.err == nil || result.count != 0 {
		t.Fatal("conflict reported as success")
	}
}

func TestExpansionRetainsSummaryEdgeAndRejectsStalePages(t *testing.T) {
	m := demoModel()
	root := k8s.DependencyNode{ID: "root", Kind: "Deployment", Name: "api"}
	more := k8s.DependencyNode{ID: "summary:root:Pod", Kind: "Pod", IsSummary: true, RemainingCount: 11}
	var doc document
	doc.page = "Dependencies"
	doc.request = m.request
	m.page = doc.page
	doc.tree(&k8s.DependencyGraph{Nodes: []k8s.DependencyNode{root, more}, Edges: []k8s.DependencyEdge{{Source: root.ID, Target: more.ID, Relation: "owns"}}})
	send(m, doc)
	more.RemainingCount = 1
	page := &k8s.DependencyGraph{Nodes: []k8s.DependencyNode{{ID: "child", Kind: "Pod", Name: "api-1"}, more}, Edges: []k8s.DependencyEdge{{Source: root.ID, Target: "child", Relation: "owns"}}}
	send(m, expansion{m.request - 1, more.ID, page, nil})
	if len(m.graph.nodes) != 2 {
		t.Fatal("accepted stale graph page")
	}
	send(m, expansion{m.request, more.ID, page, nil})
	if len(m.graph.nodes) != 3 || m.graph.nodes[2].node.RemainingCount != 1 || len(m.links) != 1 {
		t.Fatal("missing child, continuation, or link", m.body)
	}
	send(m, expansion{m.request, more.ID, &k8s.DependencyGraph{}, nil})
	if len(m.graph.nodes) != 2 || m.graph.nodes[1].node.ID != "child" {
		t.Fatal("final page removed existing nodes", m.body)
	}
}

func TestAlignedFieldsAndMissingMetrics(t *testing.T) {
	fields := strings.Split(alignedMap(map[string]string{"short": "first", "a-long-condition-key": "second"}), "\n")
	if len(fields) != 2 || strings.Index(fields[0], "second") != strings.Index(fields[1], "first") {
		t.Fatal(fields)
	}
	m := demoModel()
	m.all = []row{{name: "missing"}}
	m.samplePods()
	if s := m.samples[len(m.samples)-1]; s.count != 0 || s.total != 1 {
		t.Fatal("missing usage counted as a measurement", s)
	}
	m.rows = nil
	m.page = "Metrics"
	keys(m, "right")
	if m.page != "Metrics" {
		t.Fatal("empty dashboard opened an inspector")
	}
}

func TestForwardUsesSelectedContextAndLoopback(t *testing.T) {
	m := demoModel()
	m.client = &k8s.Client{}
	m.terminalDialog("forward")
	if len(m.dialogs) != 0 {
		t.Fatal("forward available in read-only mode")
	}
	m.allowWrites = true
	m.terminalDialog("forward")
	d := m.topDialog()
	d.fields[0].text = "65536"
	if m.submitTerminal("") != nil || d.problem == "" {
		t.Fatal("accepted invalid port")
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "kubectl"), []byte("#!/bin/sh\nprintf '%s' \"$*\" > \"$OUT\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	t.Setenv("OUT", filepath.Join(dir, "args"))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	m.life = &lifetime{ctx: ctx}
	d.fields[0].text = "9999"
	wait := m.submitTerminal("")
	if wait == nil {
		t.Fatal(d.problem)
	}
	exit := wait().(tunnelExit)
	if exit.err != nil {
		t.Fatal(exit.err)
	}
	send(m, exit)
	got, err := os.ReadFile(os.Getenv("OUT"))
	if err != nil || string(got) != "--context DEMO --namespace default port-forward --address=127.0.0.1 pods/pod-01 9999:80" || len(m.tunnels) != 0 {
		t.Fatalf("args %q %v, %d active", got, err, len(m.tunnels))
	}
}

func TestTableToEditorPreservesInteger(t *testing.T) {
	rows, _, err := decodeTable([]byte(`{"items":[{"apiVersion":"example.io/v1","kind":"Counter","metadata":{"name":"web"},"spec":{"count":9007199254740993}}]}`), false)
	if err != nil || len(rows) != 1 || !strings.Contains(asYAML(rows[0].object), "9007199254740993") {
		t.Fatalf("rounded counter in table snapshot: %v %v", rows, err)
	}
}

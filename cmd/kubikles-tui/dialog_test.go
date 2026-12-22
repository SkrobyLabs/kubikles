package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"kubikles/pkg/k8s"
)

func TestModalFocusAndLocalShortcuts(t *testing.T) {
	m := demoModel()
	keys(m, "down", "/", "q", "2", "f", "?", "r", "m")
	if m.topDialog().fields[0].text != "q2f?rm" || len(m.dialogs) != 1 || m.kind != "Pods" || len(m.favourites) > 0 || m.selected != 1 {
		t.Fatal("global shortcut leaked into form")
	}
	send(m, tea.KeyMsg{Type: tea.KeyShiftTab})
	if m.topDialog().focus != 2 {
		t.Fatal("backwards tab did not reach Cancel")
	}
	keys(m, "tab", "tab", "tab", "enter")
	if len(m.dialogs) != 0 || m.filter != "" || m.selected != 1 {
		t.Fatal("cancel changed underlying list")
	}
	keys(m, ",", "tab", "tab", "enter", "up")
	if len(m.dialogs) != 2 {
		t.Fatal("missing dropdown")
	}
	keys(m, "esc")
	if m.topDialog().focus != 2 || m.topDialog().fields[2].text != "On" {
		t.Fatal("dropdown cancel lost focus or changed field")
	}
	keys(m, "enter", "home", "enter", "tab", "tab", "enter")
	if !m.paused || len(m.dialogs) != 0 {
		t.Fatal("preference not applied")
	}
}
func TestFormValidationAndCancel(t *testing.T) {
	m := demoModel()
	keys(m, ",", "tab")
	send(m, tea.KeyMsg{Type: tea.KeyCtrlU})
	keys(m, "3", "enter")
	if m.topDialog().problem == "" || m.side != 19 {
		t.Fatal("invalid width committed")
	}
	keys(m, "0", "enter")
	if m.side != 30 {
		t.Fatal("valid width rejected")
	}
	keys(m, "n", "bad/name", "enter")
	if m.namespace != "default" || m.topDialog().problem == "" {
		t.Fatal("invalid namespace accepted")
	}
	keys(m, "esc", "N", "namespace-17", "enter")
	if m.namespace != "namespace-17" {
		t.Fatal("picker did not filter namespaces")
	}
}
func TestMouseMenuAndResize(t *testing.T) {
	m := demoModel()
	click := func(button tea.MouseButton, x, y int) {
		send(m, tea.MouseMsg{Button: button, Action: tea.MouseActionPress, X: x, Y: y})
	}
	click(tea.MouseButtonRight, 32, 4)
	if m.selected != 2 || m.topDialog().title != "pod-03" {
		t.Fatal("menu target")
	}
	b := m.box(*m.topDialog())
	click(tea.MouseButtonLeft, b.x+2, b.y+4)
	if m.topDialog().kind != "logOptions" {
		t.Fatal("log options click")
	}
	b = m.box(*m.topDialog())
	click(tea.MouseButtonLeft, b.x+18, b.y+2)
	if m.topDialog().kind != "choice" {
		t.Fatal("click did not open dropdown")
	}
	for _, w := range []int{54, 80, 128} {
		send(m, tea.WindowSizeMsg{Width: w, Height: 10})
		lines := strings.Split(ansi.Strip(m.View()), "\n")
		if len(lines) != 10 {
			t.Fatal("height overflow")
		}
		for _, line := range lines {
			if len(line) != w-1 {
				t.Fatalf("overlay width %d at %d: %q", len(line), w, line)
			}
		}
	}
	b = m.box(*m.topDialog())
	click(tea.MouseButtonLeft, b.x+3, b.y+3)
	b = m.box(*m.topDialog())
	click(tea.MouseButtonLeft, b.x+b.width-25, b.y+b.buttons)
	if m.page != "Logs / proxy" || len(m.dialogs) != 0 {
		t.Fatal(m.page)
	}
	keys(m, "/", "proxy", "enter", "n")
	if m.match != 1 {
		t.Fatal("find next failed")
	}
}
func TestModalSuppressesStaleResults(t *testing.T) {
	m := demoModel()
	cmd := m.picker("Namespace")
	keys(m, "esc", "/")
	send(m, cmd())
	if m.topDialog().kind != "filter" || len(m.topDialog().items) > 0 {
		t.Fatal("stale picker replaced active dialog")
	}
	keys(m, "esc")
	m.refresh()
	keys(m, "m")
	send(m, result{request: m.request, rows: []row{{name: "different"}}})
	if m.rows[0].name != "pod-01" || m.refreshing {
		t.Fatal("background refresh changed modal target")
	}
}
func TestSavedViewRoundTrip(t *testing.T) {
	m := demoModel()
	m.client = &k8s.Client{}
	m.path = filepath.Join(t.TempDir(), "favourites")
	m.openDialog("save")
	keys(m, "errors", "tab", "crash", "enter")
	m.saved = nil
	m.readViews()
	if len(m.saved) != 1 || m.saved[0].Filter != "crash" {
		t.Fatal("disk round trip")
	}
	m.client = nil
	keys(m, "2", "v", "enter")
	if m.kind != "Pods" || m.filter != "crash" || m.rows[0].name != "pod-05" {
		t.Fatal("view restore")
	}
	keys(m, "v")
	send(m, tea.KeyMsg{Type: tea.KeyCtrlD})
	keys(m, "enter")
	if len(m.saved) != 1 {
		t.Fatal("removal must default to cancel")
	}
	send(m, tea.KeyMsg{Type: tea.KeyCtrlD})
	keys(m, "tab", "enter")
	if len(m.saved) != 0 {
		t.Fatal("confirmed removal failed")
	}
}
func TestConfirmedWorkloadPatch(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "PATCH" || r.URL.Path != "/apis/apps/v1/namespaces/default/deployments/web" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL)
		}
		var patch struct {
			Metadata struct{ UID, ResourceVersion string }
			Spec     struct {
				Replicas int
				Template struct {
					Metadata struct{ Annotations map[string]string }
				}
			}
		}
		if json.NewDecoder(r.Body).Decode(&patch) != nil || patch.Metadata.UID != "uid" || patch.Metadata.ResourceVersion != "42" {
			t.Error("missing identity preconditions")
		}
		switch calls.Add(1) {
		case 1:
			if patch.Spec.Replicas != 5 {
				t.Error("wrong replica count")
			}
		case 2:
			if patch.Spec.Template.Metadata.Annotations["kubectl.kubernetes.io/restartedAt"] == "" {
				t.Error("missing restart annotation")
			}
		default:
			t.Error("extra request")
		}
		w.WriteHeader(http.StatusConflict)
	}))
	defer server.Close()
	m := demoModel()
	keys(m, "2")
	m.client = &k8s.Client{}
	api, err := rest.UnversionedRESTClientFor(&rest.Config{Host: server.URL, ContentConfig: rest.ContentConfig{NegotiatedSerializer: scheme.Codecs.WithoutConversion()}})
	if err != nil {
		t.Fatal(err)
	}
	m.api = api
	m.rows[0] = row{name: "web", ns: "default", object: map[string]any{"metadata": map[string]any{"uid": "uid", "resourceVersion": "42"}, "spec": map[string]any{"replicas": 3}}}
	m.openDialog("scale")
	if len(m.dialogs) != 0 {
		t.Fatal("read-only bypass")
	}
	m.allowWrites = true
	m.openDialog("scale")
	send(m, tea.KeyMsg{Type: tea.KeyCtrlU})
	keys(m, "5", "enter", "enter")
	if calls.Load() != 0 || m.topDialog().kind != "scale" {
		t.Fatal("first Enter must cancel confirm")
	}
	keys(m, "enter", "tab", "enter")
	if calls.Load() != 1 || m.writing || m.topDialog().kind != "help" {
		t.Fatal("conflict not reported")
	}
	keys(m, "esc")
	m.openDialog("restart")
	keys(m, "enter", "tab", "enter")
	if calls.Load() != 2 {
		t.Fatal("confirmed restart failed")
	}
}

func TestActionSearchColumnsAndReferences(t *testing.T) {
	m := demoModel()
	send(m, tea.KeyMsg{Type: tea.KeyCtrlP})
	keys(m, "columns", "enter")
	if m.topDialog().kind != "columns" {
		t.Fatal("palette did not open column settings")
	}
	send(m, tea.KeyMsg{Type: tea.KeySpace})
	keys(m, "esc", "esc")
	if m.hidden[m.kind]["Ready"] {
		t.Fatal("cancel changed table")
	}
	keys(m, "b")
	send(m, tea.KeyMsg{Type: tea.KeySpace})
	keys(m, "enter")
	for _, col := range m.columns(90) {
		if col.key == "Ready" {
			t.Fatal("hidden column rendered")
		}
	}
	keys(m, "d")
	send(m, tea.MouseMsg{Button: tea.MouseButtonLeft, Action: tea.MouseActionPress, X: 20, Y: m.height - 2})
	keys(m, "settings", "enter")
	if m.kind != "ConfigMaps" || m.rows[m.selected].name != "settings" {
		t.Fatal("wrong dependency")
	}
}

func TestPickerRetryAndNestedFocus(t *testing.T) {
	m := demoModel()
	keys(m, "m", "L", "enter", "down", "enter")
	if m.topDialog().fields[0].text != "proxy" {
		t.Fatal("dropdown selection discarded")
	}
	keys(m, "esc")
	if m.topDialog().kind != "actions" || m.page != "" {
		t.Fatal("Escape leaked to the underlying window")
	}
	keys(m, "esc", "n", "q", "tab", "tab", "enter")
	if len(m.dialogs) != 0 || m.namespace != "default" {
		t.Fatal("Cancel applied changes")
	}
}

func TestCompareDialogDoesNotMutateSnapshots(t *testing.T) {
	m := demoModel()
	original := asYAML(m.rows[0].object)
	keys(m, "D", "enter", "pod-02", "enter", "tab", "tab", "enter")
	if m.page != "Comparison" || !strings.Contains(m.body, "No differences") {
		t.Fatalf("generated fields affected comparison: %s", m.body)
	}
	if !strings.Contains(m.View(), "Comparison") {
		t.Fatal("missing comparison title")
	}
	keys(m, "esc", "D", "tab", "enter", "down", "enter", "tab", "enter")
	if !strings.Contains(m.body, "+  name: pod-02") || !strings.Contains(m.body, "-  name: pod-01") {
		t.Fatal(m.body)
	}
	if original != asYAML(m.rows[0].object) {
		t.Fatal("comparison modified pod")
	}
}

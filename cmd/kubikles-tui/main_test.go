package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"kubikles/pkg/k8s"
)

func demoModel() *model {
	m := newModel("default")
	m.width, m.height = 80, 12
	send(&m, m.fetch()())
	return &m
}
func send(m *model, msg tea.Msg) {
	next, cmd := m.Update(msg)
	*m = next.(model)
	if cmd != nil {
		send(m, cmd())
	}
}
func keys(m *model, keys ...string) {
	for _, key := range keys {
		typ, ok := map[string]tea.KeyType{"enter": tea.KeyEnter, "esc": tea.KeyEsc, "tab": tea.KeyTab, "down": tea.KeyDown, "left": tea.KeyLeft, "right": tea.KeyRight, "end": tea.KeyEnd}[key]
		if ok {
			send(m, tea.KeyMsg{Type: typ})
		} else {
			send(m, tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(key)})
		}
	}
}

func TestKeyboard(t *testing.T) {
	m := demoModel()
	keys(m, "tab", "left")
	if !m.collapsed["Workloads"] {
		t.Fatal("collapse")
	}
	keys(m, "right", "down", "down", "enter", "f")
	if m.kind != "Deployments" || m.menu()[1].label != "Deployments" {
		t.Fatal("favourite")
	}
	keys(m, "tab", "f", "tab", ":", "po", "enter", "/", "pending", "enter")
	if len(m.favourites) != 0 || len(m.rows) != 5 {
		t.Fatal("filter or unstar")
	}
	keys(m, "enter", "y")
	if m.page != "YAML" || !strings.Contains(m.body, "pod-07") {
		t.Fatal("YAML")
	}
	keys(m, "esc", "esc", "l", "c")
	if m.page != "Logs / proxy" || m.offset == 0 {
		t.Fatal("log view")
	}
	keys(m, "esc", "n", "other", "enter", "end")
	if m.namespace != "other" || m.selected != 39 || m.top != 33 {
		t.Fatal("namespace or scroll")
	}
	keys(m, "?", "end")
	if !strings.Contains(m.View(), "Quit") {
		t.Fatal("help")
	}
}
func TestMouse(t *testing.T) {
	m := demoModel()
	click := func(x, y int) {
		send(m, tea.MouseMsg{X: x, Y: y, Button: tea.MouseButtonLeft, Action: tea.MouseActionPress})
	}
	click(7, 4)
	click(32, 4)
	if m.kind != "Deployments" || m.selected != 2 || !strings.Contains(m.View(), "Mouse OK") {
		t.Fatal("selection")
	}
	send(m, tea.MouseMsg{X: 32, Y: 4, Button: tea.MouseButtonWheelDown, Action: tea.MouseActionPress})
	if m.selected != 3 {
		t.Fatal("scroll")
	}
	click(32, 5)
	if m.page != "Details" {
		t.Fatal("inspect")
	}
	click(32, 1)
	click(1, 4)
	if m.page != "" || len(m.favourites) != 1 {
		t.Fatal("back and star")
	}
	m.keyboard = true
	click(31, 2)
	if m.selected != 3 {
		t.Fatal("keyboard only")
	}
}
func TestStaleAndUnsafeData(t *testing.T) {
	m := demoModel()
	old := m.fetch()
	keys(m, "2")
	send(m, old())
	if m.rows[0].name != "deployment-01" {
		t.Fatal("stale result")
	}
	if printable("a\x1b[2J\nb") != "a?[2J?b" {
		t.Fatal("unsafe terminal text")
	}
}
func TestKubeconfig(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Errorf("unexpected method %s", r.Method)
		}
		switch r.URL.Path {
		case "/api/v1/namespaces/test/pods":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"apiVersion":"v1","kind":"PodList","items":[{"metadata":{"name":"sample"},"spec":{"containers":[{"name":"app"}]},"status":{"phase":"Running"}}]}`)
		case "/api/v1/namespaces/test/pods/sample/log":
			if r.URL.Query().Get("container") != "app" || r.URL.Query().Get("tailLines") != "200" {
				t.Errorf("log query %v", r.URL.Query())
			}
			fmt.Fprint(w, "log text")
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	config := filepath.Join(t.TempDir(), "config")
	if err := os.WriteFile(config, []byte(fmt.Sprintf(`apiVersion: v1
kind: Config
current-context: local
contexts:
- name: local
  context:
    cluster: fake
    user: fake
clusters:
- name: fake
  cluster:
    server: %s
users:
- name: fake
  user: {}
`, server.URL)), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KUBECONFIG", config)
	c, err := k8s.NewCLIClient("")
	if err != nil {
		t.Fatal(err)
	}
	m := newModel("test")
	m.client = c
	send(&m, m.fetch()())
	if len(m.rows) != 1 || m.rows[0].name != "sample" {
		t.Fatal(m.problem)
	}
	keys(&m, "l")
	if m.body != "log text" {
		t.Fatal(m.body)
	}
}

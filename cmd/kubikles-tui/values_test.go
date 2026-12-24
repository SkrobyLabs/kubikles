package main

import (
	"os"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"
	v1 "k8s.io/api/core/v1"
	quantity "k8s.io/apimachinery/pkg/api/resource"
	"kubikles/pkg/k8s"
)

func TestSelectAndCopyWrappedEnvironmentValue(t *testing.T) {
	m := demoModel()
	m.width, m.height = 54, 22
	p := m.rows[0].object.(*v1.Pod)
	value := "   https://a.example/" + strings.Repeat("segment/", 12) + "\n  café\tend  "
	p.Spec.Containers[0].Env[0].Value = value
	keys(m, "enter", "right", "right")
	click := tea.MouseMsg{Button: tea.MouseButtonLeft, Action: tea.MouseActionPress, X: 8, Y: 4}
	send(m, click)
	if m.values.selected != -1 {
		t.Fatal("single click selected a value")
	}
	send(m, click)
	if m.values.selected != 0 || len(m.values.parts[0]) < 3 {
		t.Fatalf("wrapped selection %v", m.values)
	}
	for _, part := range m.values.parts[0] {
		line := m.wrapped[part.line]
		highlighted := m.values.highlight(part.line, line, m.width-1)
		if !strings.Contains(highlighted, "\x1b[1;30;43m"+cellSlice(line, part.left, part.right)+"\x1b[0m") {
			t.Fatalf("wrong highlight %q", highlighted)
		}
	}
	send(m, tea.WindowSizeMsg{Width: 120, Height: 18})
	if len(m.values.parts[0]) != 3 {
		t.Fatalf("selection did not reflow: %v", m.values.parts)
	}
	path := captureClipboard(t)
	lines := strings.Split(ansi.Strip(m.View()), "\n")
	x := strings.Index(lines[m.height-2], "Ctrl+Y")
	if x < 0 {
		t.Fatal("missing copy action")
	}
	send(m, tea.MouseMsg{Button: tea.MouseButtonLeft, Action: tea.MouseActionPress, X: x, Y: m.height - 2})
	got, err := os.ReadFile(path)
	if err != nil || string(got) != value {
		t.Fatalf("wrong clipboard data %q %v", got, err)
	}
	keys(m, "down")
	send(m, tea.KeyMsg{Type: tea.KeyCtrlY})
	got, _ = os.ReadFile(path)
	if string(got) != "Secret credentials/password (masked)" {
		t.Fatalf("unexpected secret reference %q", got)
	}
	keys(m, "right")
	if m.copyValue() != nil {
		t.Fatal("stale selection after tab change")
	}
}

func TestContainerSelectionUsesIndividualCells(t *testing.T) {
	m := demoModel()
	m.height = 10
	p := m.rows[0].object.(*v1.Pod)
	c := &p.Spec.Containers[0]
	c.Image = "registry.example.com/app:stable"
	c.Resources.Requests = v1.ResourceList{v1.ResourceCPU: quantity.MustParse("125m")}
	c.Resources.Limits = v1.ResourceList{v1.ResourceCPU: quantity.MustParse("1")}
	keys(m, "enter", "right")
	path := captureClipboard(t)
	for _, want := range []string{"Running", "true", "0", c.Image, "125m", "1"} {
		keys(m, "j", "c")
		data, err := os.ReadFile(path)
		if err != nil || string(data) != want {
			t.Fatalf("wanted %q got %q %v", want, data, err)
		}
	}
	if m.offset == 0 {
		t.Fatal("cursor did not scroll into view")
	}
	keys(m, "k", "c")
	if data, _ := os.ReadFile(path); string(data) != "125m" {
		t.Fatal("backwards selection lost column")
	}
}

func TestDoubleClickRequiresSameValueWithinInterval(t *testing.T) {
	m := demoModel()
	keys(m, "enter", "right", "right")
	now := time.Now()
	m.clickValue(1, 29, now, false)
	m.clickValue(1, 30, now.Add(time.Second), false)
	if m.values.selected >= 0 {
		t.Fatal("slow clicks selected")
	}
	m.clickValue(2, 30, now.Add(time.Second+time.Millisecond), false)
	if m.values.selected >= 0 {
		t.Fatal("unrelated clicks selected")
	}
	m.clickValue(2, 30, now.Add(time.Second+2*time.Millisecond), false)
	if m.values.selected != 1 {
		t.Fatal("double click missed value")
	}
}

func TestGoToResourceFromGraph(t *testing.T) {
	for _, method := range []string{"keyboard", "menu", "footer"} {
		m := demoModel()
		m.height = 24
		keys(m, "d")
		switch method {
		case "keyboard":
			keys(m, "down", "right", "g")
		case "menu":
			p := m.graph.canvas.boxes[2]
			send(m, tea.MouseMsg{Button: tea.MouseButtonRight, Action: tea.MouseActionPress, X: p.x + 3, Y: p.y + 3})
			if m.topDialog().title != "ConfigMap / settings" || m.topDialog().items[0].value != "goResource" {
				t.Fatal("menu targeted wrong resource")
			}
			keys(m, "enter")
		case "footer":
			keys(m, "down", "right")
			row := strings.Split(ansi.Strip(m.View()), "\n")[m.height-2]
			send(m, tea.MouseMsg{Button: tea.MouseButtonLeft, Action: tea.MouseActionPress, X: strings.Index(row, "go to resource"), Y: m.height - 2})
		}
		if m.page != "" || m.kind != "ConfigMaps" || m.rows[m.selected].name != "settings" || m.namespace != "default" {
			t.Fatalf("%s failed: %s %s", method, m.page, m.kind)
		}
		keys(m, "esc")
		if m.kind != "Pods" || m.rows[m.selected].name != "pod-01" {
			t.Fatal("lost origin")
		}
	}
}

func TestGraphCustomKindRequiresUnambiguousGroup(t *testing.T) {
	g := graphFixture("pod", "pool")
	g.Nodes[1].Kind = "KafkaNodePool"
	g.Edges = []k8s.DependencyEdge{{Source: "pool", Target: "pod", Relation: "owns"}}
	for _, ambiguous := range []bool{false, true} {
		m := demoModel()
		m.custom = map[string]resource{"cr:pools.example": {title: "KafkaNodePool", scoped: true}}
		if ambiguous {
			m.custom["cr:pools.other"] = resource{title: "KafkaNodePool", scoped: true}
		}
		m.page = "Dependencies"
		doc := document{page: m.page, request: m.request}
		doc.tree(g)
		send(m, doc)
		keys(m, "down", "g")
		if ambiguous && m.kind != "Pods" || !ambiguous && m.kind != "cr:pools.example" {
			t.Fatalf("ambiguous=%v opened %s", ambiguous, m.kind)
		}
	}
}

func TestInspectorShortcutsFitTwoRows(t *testing.T) {
	for _, width := range []int{54, 80, 120} {
		m := demoModel()
		m.width = width
		for _, page := range []string{"Containers", "Environment", "Dependencies", "Logs"} {
			cmd := m.show(page)
			if cmd != nil {
				send(m, cmd())
			} else {
				send(m, tea.WindowSizeMsg{Width: width, Height: 12})
			}
			rows := strings.Split(ansi.Strip(m.View()), "\n")
			if len(rows) != m.height {
				t.Fatalf("%s height %d", page, len(rows))
			}
			for _, s := range rows[m.height-2:] {
				if len(s) > width-1 {
					t.Fatalf("overflow %q", s)
				}
			}
			if !strings.Contains(rows[m.height-1], "Esc back") {
				t.Fatal("no back action", rows)
			}
			want := "Ctrl+Y copy"
			if page == "Dependencies" {
				want = "go to resource"
			}
			if !strings.Contains(rows[m.height-2], want) {
				t.Fatalf("%s missing %s", page, want)
			}
		}
	}
}

package main

import (
	"os"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"
)

func TestYAMLCopyUsesSourceAcrossWrapsAndResizes(t *testing.T) {
	path := captureClipboard(t)
	m := demoModel()
	m.width = 54
	m.height = 12
	m.rows[0].object = map[string]any{"data": map[string]string{"note": "café " + strings.Repeat("long ", 30) + "end"}, "kind": "ConfigMap"}
	keys(m, "y")
	original := asYAML(m.rows[0].object)
	check := func(want string) {
		got, err := os.ReadFile(path)
		if err != nil || string(got) != want {
			t.Fatalf("copy %q, want %q (%v)", got, want, err)
		}
	}
	keys(m, "C")
	check(original)
	mouse := func(action tea.MouseAction, x, y int) {
		send(m, tea.MouseMsg{Action: action, Button: tea.MouseButtonLeft, X: x, Y: y})
	}
	// Select backwards across the first soft wrap. Non-ASCII runes occupy
	// one printable cell and must survive in the source.
	mouse(tea.MouseActionPress, 5, 4)
	mouse(tea.MouseActionMotion, 9, 3)
	mouse(tea.MouseActionRelease, 9, 3)
	want := string([]rune(strings.Split(original, "\n")[1])[8:56])
	keys(m, "c")
	check(want)
	send(m, tea.WindowSizeMsg{Width: 90, Height: 12})
	if !strings.Contains(ansi.Strip(m.View()), "Selected") {
		t.Fatal("lost range on resize")
	}
	send(m, tea.KeyMsg{Type: tea.KeyCtrlY})
	check(want)
	keys(m, "C")
	check(original)
	keys(m, "esc", "v", "down", "c")
	check(strings.Join(strings.Split(original, "\n")[:2], "\n"))
	keys(m, "esc", "esc")
	if m.page != "" || m.selection.active {
		t.Fatal("selection survived close")
	}
}

func TestDetailsCopyForNonPodResource(t *testing.T) {
	path := captureClipboard(t)
	m := demoModel()
	keys(m, "2", "enter", "down", "c")
	if got, _ := os.ReadFile(path); string(got) != "deployment-01" {
		t.Fatalf("wrong name %q", got)
	}
	keys(m, "C")
	if got, _ := os.ReadFile(path); string(got) != m.body || !strings.Contains(m.body, "-- METADATA") {
		t.Fatal("expected entire resource details")
	}
	keys(m, "v", "down", "right")
	if m.selection.active || m.page != "YAML" {
		t.Fatal("selection leaked across tabs")
	}
}
func TestWideTableReclaimsExcessNameWidth(t *testing.T) {
	m := demoModel()
	m.namespace = "*"
	m.width = 297
	m.height = 70
	m.rows[0].ns = "internal-myproject-dev-workspace"
	cols := m.columns(m.width - m.sideWidth() - 1)
	total := 0
	for _, c := range cols {
		total += c.width
	}
	if total != m.width-m.sideWidth()-1 || cols[0].width > 60 || cols[1].width < len(m.rows[0].ns)+2 {
		t.Fatal(cols)
	}
	if !strings.Contains(ansi.Strip(m.View()), m.rows[0].ns) {
		t.Fatal("namespace truncated")
	}
}

package main

import (
	"fmt"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
)

// Reserve the same two rows for shortcuts at every width, keeping the
// viewport and mouse coordinates stable when a selection changes.
func (m model) inspectorKeys() (string, string) {
	top, bottom := "Left/Right tabs  j/k scroll  PgUp/PgDn page", "Esc back  / find  Ctrl+Q quit"
	if m.tab < 0 {
		top = "j/k scroll  PgUp/PgDn page"
	}
	if m.page == "Cluster capacity" || m.page == "Prometheus history" {
		top += "  r refresh"
	}
	if len(m.links) > 0 {
		top = "[ ] choose  Enter follow  j/k scroll"
	}
	if len(m.values.fields) > 0 {
		top = "Up/Down value  Ctrl+Y copy  Left/Right tabs"
		if len(m.links) > 0 {
			bottom = "Esc back  [ ] reference  Enter follow  / find"
		}
	}
	if m.selectable() {
		if len(m.values.fields) == 0 {
			top = "C copy all  v select  Ctrl+Y copy"
		} else {
			top = "Up/Down value  Ctrl+Y copy  C copy all  v select"
		}
		if s := m.selection; s.active {
			top = "j/k extend  Ctrl+Y copy  C copy all"
			bottom = "Esc clear  PgUp/PgDn extend"
		}
	}
	if m.inLogs() {
		top = "F live  g filters  x colour  Ctrl+Y copy"
		bottom = "Esc back  L options  / find  End follow"
	}
	if m.page == "Dependencies" {
		top = "[ ] choose  g go to resource  t blocks"
		bottom = "Esc back  j/k scroll  / find"
		if m.blocks() {
			top = "Arrows move  [ ] refs  g go to resource"
			bottom = "Esc back  Enter inspect  Space fold  t tree"
			if m.width >= 74 {
				bottom += "  h/l pan"
			}
			b := m.graph.nodes[m.graph.canvas.boxes[m.graph.cursor].id]
			if b.node.IsSummary {
				top = "Arrows move  Enter load more"
				bottom = "Esc back  t tree"
			} else if b.link < 0 && b.parent >= 0 {
				top = "Arrows move  Space fold"
			}
		}
	}
	return top, bottom
}

func stripButtons(text string, width int) []tabButton {
	items := strings.Split(text, "  ")
	gap := max(2, min(5, 2+(width-1-len(text))/max(1, len(items)-1)))
	x := 1
	var buttons []tabButton
	for _, item := range items {
		key, _, ok := strings.Cut(item, " ")
		if strings.HasPrefix(item, "[ ] ") {
			key = "[ ]"
		}
		if !ok || x+len(item) > width {
			break
		}
		buttons = append(buttons, tabButton{x, key, item})
		x += len(item) + gap
	}
	return buttons
}
func keyStrip(text string, width int) string {
	var out strings.Builder
	used := 0
	for _, b := range stripButtons(text, width) {
		out.WriteString(strings.Repeat(" ", b.x-used))
		out.WriteString(cell("1;30;46", b.name, len(b.name)))
		out.WriteString(b.label[len(b.name):])
		used = b.x + len(b.label)
	}
	out.WriteString(strings.Repeat(" ", width-used))
	return out.String()
}
func (m *model) clickStrip(x, y int) tea.Cmd {
	top, bottom := m.inspectorKeys()
	row := top
	if y == m.height-1 {
		if m.notice != "" || m.writing {
			m.actions(0, y)
			return nil
		}
		row = "m menu  " + bottom
	}
	for _, b := range stripButtons(row, m.width-1) {
		if x < b.x || x >= b.x+len(b.label) {
			continue
		}
		key := b.name
		switch key {
		case "[ ]":
			if len(m.links) > 0 {
				return m.openDialog("references")
			}
			return nil
		case "Ctrl+Q":
			// A stray click must not end the session.
			m.notice = quitHint
			return nil
		case "Esc":
			return m.update(tea.KeyMsg{Type: tea.KeyEsc})
		case "Enter":
			return m.update(tea.KeyMsg{Type: tea.KeyEnter})
		case "Ctrl+Y":
			return m.update(tea.KeyMsg{Type: tea.KeyCtrlY})
		case "End":
			return m.update(tea.KeyMsg{Type: tea.KeyEnd})
		case "Space":
			return m.update(tea.KeyMsg{Type: tea.KeySpace})
		case "Up/Down", "Arrows":
			return m.update(tea.KeyMsg{Type: tea.KeyDown})
		case "Left/Right":
			return m.update(tea.KeyMsg{Type: tea.KeyRight})
		case "j/k":
			key = "j"
		case "h/l":
			key = "l"
		case "PgUp/PgDn":
			return m.update(tea.KeyMsg{Type: tea.KeyPgDown})
		}
		return m.update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(key)})
	}
	return nil
}
func (m model) inspectorInfo() string {
	count := fmt.Sprintf("Lines %d-%d of %d", m.offset+1, min(m.offset+m.capacity(), len(m.wrapped)), len(m.wrapped))
	info := m.cluster + " / " + m.namespace
	if len(m.links) > 0 {
		l := m.links[m.link]
		info = fmt.Sprintf("Ref %d/%d  > %s / %s", m.link+1, len(m.links), l.kind, l.name)
	}
	if m.blocks() {
		info = m.graph.selectionHint()
		if m.graph.pan > 0 {
			info = "< " + info
		}
		if m.graph.pan < m.graph.canvas.limit {
			info = "> " + info
		}
	}
	if len(m.values.fields) > 0 && m.values.selected >= 0 {
		count = fmt.Sprintf("Value %d/%d", m.values.selected+1, len(m.values.fields))
	}
	if m.selection.active {
		b := m.selection.bounds()
		return fmt.Sprintf("Selected %d bytes    %s", b.end-b.start, count)
	}
	return count + "    " + info
}

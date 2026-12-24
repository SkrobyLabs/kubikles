package main

import (
	"sort"
	"unicode/utf8"

	tea "github.com/charmbracelet/bubbletea"
)

// See glyph for the cells that each source rune uses. Store only the byte
// bounds of each visual row, never a second copy of the manifest.
type textSelection struct {
	rows             []valueRange
	anchor, head     valueRange
	dragging, active bool
}

func (m model) selectable() bool {
	switch m.page {
	case "YAML", "Details", "Spec", "Status", "Schema", "Containers", "Environment", "Volumes":
		return true
	}
	return false
}
func (s *textSelection) layout(body string, width int) {
	s.rows = nil
	start, count := 0, 0
	for i, r := range body {
		if r == '\n' {
			s.rows = append(s.rows, valueRange{start, i})
			start = i + 1
			count = 0
			continue
		}
		_, w := glyph(r)
		if count > 0 && count+w > width {
			s.rows = append(s.rows, valueRange{start, i})
			start = i
			count = 0
		}
		count += w
	}
	if start < len(body) || len(s.rows) == 0 {
		s.rows = append(s.rows, valueRange{start, len(body)})
	}
	s.dragging = false
}
func (s textSelection) bounds() valueRange {
	return valueRange{min(s.anchor.start, s.head.start), max(s.anchor.end, s.head.end)}
}
func (s textSelection) rowAt(pos int) int {
	return clamp(sort.Search(len(s.rows), func(i int) bool { return s.rows[i].end > pos || s.rows[i].start == pos }), len(s.rows))
}
func (s textSelection) point(body string, row, x int) valueRange {
	r := s.rows[clamp(row, len(s.rows))]
	i := r.start + byteAt(body[r.start:r.end], max(0, x))
	_, n := utf8.DecodeRuneInString(body[i:r.end])
	end := i + n
	// Keep combining marks with their base character.
	for end < r.end {
		mark, size := utf8.DecodeRuneInString(body[end:r.end])
		if _, w := glyph(mark); w > 0 || mark == '\n' {
			break
		}
		end += size
	}
	return valueRange{i, end}
}
func (m *model) dragText(e tea.MouseMsg) bool {
	s := &m.selection
	if len(s.rows) == 0 {
		return false
	}
	if e.Action == tea.MouseActionRelease {
		s.dragging = false
		return false
	}
	if e.Action == tea.MouseActionPress && e.Button == tea.MouseButtonLeft && e.Y >= 2 && e.Y < m.height-3 {
		s.anchor = s.point(m.body, m.offset+e.Y-2, e.X-1)
		s.head = s.anchor
		s.dragging = true
		s.active = false
		m.search = ""
		m.notice = ""
		return false
	}
	if e.Action != tea.MouseActionMotion || !s.dragging || e.Button != tea.MouseButtonLeft {
		return false
	}
	if e.Y < 2 {
		m.offset = max(0, m.offset-1)
	}
	if e.Y >= m.height-3 {
		m.offset = min(max(0, len(s.rows)-m.capacity()), m.offset+1)
	}
	s.head = s.point(m.body, m.offset+clamp(e.Y-2, m.capacity()), e.X-1)
	s.active = true
	m.values.selected = -1
	m.values.clicked = -1
	return true
}
func (m model) highlightText(i int, text string, w int) string {
	s := m.selection
	if !s.active || i >= len(s.rows) {
		return ""
	}
	r, b := s.rows[i], s.bounds()
	lo, hi := max(r.start, b.start), min(r.end, b.end)
	if lo >= hi {
		return ""
	}
	left := cells(m.body[r.start:lo])
	right := left + cells(m.body[lo:hi])
	return " " + cellSlice(text, 0, left) + cell("1;30;43", cellSlice(text, left, right), right-left) + cell("0", cellSlice(text, right, w), w-1-right)
}
func (m model) copyDocument(all bool) tea.Cmd {
	if !all && m.selection.active {
		b := m.selection.bounds()
		return copyText(m.body[b.start:b.end], "Copied selection")
	}
	if !all && len(m.values.fields) > 0 && m.values.selected >= 0 {
		return m.copyValue()
	}
	return copyText(m.body, "Copied "+m.page)
}
func (m *model) selectionKey(key string) (bool, tea.Cmd) {
	s := &m.selection
	if !m.selectable() || len(s.rows) == 0 {
		return false, nil
	}
	switch key {
	case "C":
		return true, m.copyDocument(true)
	case "c", "ctrl+y", "ctrl+c":
		if key == "ctrl+c" && !s.active && (len(m.values.fields) == 0 || m.values.selected < 0) {
			m.notice = "Select text or press C to copy all. Ctrl+Q quits."
			return true, nil
		}
		return true, m.copyDocument(false)
	case "v":
		if s.active {
			s.active = false
			return true, nil
		}
		i := m.offset
		if m.search != "" {
			i = m.match
		}
		if v := m.values; v.selected >= 0 && v.selected < len(v.parts) && len(v.parts[v.selected]) > 0 {
			i = v.parts[v.selected][0].line
		}
		s.anchor = s.rows[clamp(i, len(s.rows))]
		s.head = s.anchor
		s.active = true
		m.values.selected = -1
		m.search = ""
		return true, nil
	}
	if !s.active {
		return false, nil
	}
	i := s.rowAt(s.head.start)
	switch key {
	case "esc":
		s.dragging = false
		s.active = false
		return true, nil
	case "down", "j":
		i++
	case "up", "k":
		i--
	case "pgdown":
		i += m.capacity()
	case "pgup":
		i -= m.capacity()
	case "home":
		i = 0
	case "end":
		i = len(s.rows) - 1
	case "/":
		s.active = false
		return false, nil
	default:
		return false, nil
	}
	i = clamp(i, len(s.rows))
	s.head = s.rows[i]
	m.offset = scroll(m.offset, i, len(s.rows), m.capacity())
	return true, nil
}

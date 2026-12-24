package main

import (
	"fmt"

	"slices"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

// Keep the original byte ranges separate from terminal coordinates. Only
// the rendered text is wrapped and sanitised, never the clipboard payload.
type valueRange struct{ start, end int }
type decoration struct {
	style  string
	target location
}
type inspectorText struct {
	width int
	decor map[int]decoration
	strings.Builder
	fields []valueRange
}

func (b *inspectorText) line(format string, args ...any) { fmt.Fprintf(b, format+"\n", args...) }
func (b *inspectorText) value(s string) {
	if s == "" {
		return
	}
	start := b.Len()
	b.WriteString(s)
	b.fields = append(b.fields, valueRange{start, b.Len()})
}
func (b *inspectorText) field(prefix, s string) {
	b.WriteString(prefix)
	b.value(s)
	b.WriteByte('\n')
}
func (b *inspectorText) column(s string, width int) {
	b.WriteString(strings.Repeat(" ", max(0, width-cells(s))))
	b.value(s)
}

type valuePart struct{ line, left, right int }
type span struct {
	left, right int
	style       string
}
type valueSelection struct {
	decor             map[int]decoration
	colors            map[int][]span
	request           int
	fields            []valueRange
	parts             [][]valuePart
	selected, clicked int
	at                time.Time
}

func (v *valueSelection) layout(body string, width int) {
	v.parts = make([][]valuePart, len(v.fields))
	row, x, field := 0, 0, 0
	for pos, r := range body {
		for field < len(v.fields) && pos >= v.fields[field].end {
			field++
		}
		if field == len(v.fields) {
			break
		}
		if r == '\n' {
			row++
			x = 0
			continue
		}
		_, w := glyph(r)
		if x > 0 && x+w > width {
			row++
			x = 0
		}
		if pos >= v.fields[field].start {
			parts := v.parts[field]
			if len(parts) == 0 || parts[len(parts)-1].line != row {
				v.parts[field] = append(parts, valuePart{row, x, x + w})
			} else {
				parts[len(parts)-1].right = x + w
			}
		}
		x += w
	}
	v.colors = map[int][]span{}
	for i, parts := range v.parts {
		d := v.decor[i]
		for j, p := range parts {
			style := d.style
			if d.target.name != "" {
				if style == "" {
					style = "36"
				}
				style = "4;" + style
				if j == 0 && p.left >= 2 {
					p.left -= 2
				}
			}
			if style != "" {
				v.colors[p.line] = append(v.colors[p.line], span{p.left, p.right, style})
			}
		}
	}
}
func (v valueSelection) colored(row int, text string, width int) string {
	if len(v.colors[row]) == 0 {
		return ""
	}
	var out strings.Builder
	out.WriteByte(' ')
	x := 0
	for _, p := range v.colors[row] {
		if p.right > cells(text) || p.left < x {
			return ""
		}
		out.WriteString(cellSlice(text, x, p.left))
		out.WriteString(cell(p.style, cellSlice(text, p.left, p.right), p.right-p.left))
		x = p.right
	}
	out.WriteString(cell("0", cellSlice(text, x, width), width-1-x))
	return out.String()

}
func (v valueSelection) hit(row, x int) int {
	for i, parts := range v.parts {
		for _, p := range parts {
			if p.line > row {
				return -1
			}
			if p.line == row && x >= p.left && x < p.right {
				return i
			}
		}
	}
	return -1
}
func (v valueSelection) highlight(row int, text string, width int) string {
	if v.selected < 0 || v.selected >= len(v.parts) {
		return ""
	}
	for _, p := range v.parts[v.selected] {
		if p.line == row && p.right <= cells(text) {
			return " " + cellSlice(text, 0, p.left) + cell("1;30;43", cellSlice(text, p.left, p.right), p.right-p.left) + cell("0", cellSlice(text, p.right, width), width-1-p.right)
		}
	}
	return ""
}
func (m *model) revealValue() {
	v := &m.values
	if v.selected < 0 || v.selected >= len(v.parts) {
		return
	}
	m.syncReference()
	parts := v.parts[v.selected]
	if len(parts) == 0 {
		return
	}
	first, last := parts[0].line, parts[len(parts)-1].line
	m.offset = max(0, min(first, max(m.offset, last+1-m.capacity())))
}
func (m *model) moveValue(step int) {
	v := &m.values
	if v.selected < 0 {
		v.selected = len(v.parts) - 1
		for i, parts := range v.parts {
			if len(parts) == 0 || parts[len(parts)-1].line < m.offset {
				continue
			}
			if parts[0].line >= m.offset+m.capacity() && v.selected < i {
				break
			}
			v.selected = i
			if step > 0 {
				break
			}
		}
	} else {
		v.selected = clamp(v.selected+step, len(v.fields))
	}
	m.search = ""
	m.revealValue()
}
func (m *model) clickValue(row, x int, now time.Time, right bool) {
	v := &m.values
	id := v.hit(row, x)
	if id >= 0 && (right || id == v.clicked && now.Sub(v.at) <= 450*time.Millisecond) {
		v.selected = id
		m.syncReference()
		v.clicked = -1
		m.search = ""
	} else {
		v.clicked = id
		v.at = now
		v.selected = -1
	}
}
func (m model) copyValue() tea.Cmd {
	v := m.values
	if v.selected < 0 || v.selected >= len(v.fields) {
		return nil
	}
	f := v.fields[v.selected]
	return copyText(m.body[f.start:f.end], "Copied value")
}
func copyText(text, message string) tea.Cmd {
	return func() tea.Msg {
		note, err := writeClipboard(text)
		if err != nil {
			return feedback("Copy failed: " + err.Error())
		}
		return feedback(message + note)
	}
}

func (m *model) syncReference() {
	if t := m.values.decor[m.values.selected].target; t.name != "" {
		if i := slices.Index(m.links, t); i >= 0 {
			m.link = i
		}
	}
}
func (m *model) focusReference() {
	for i := range m.values.parts {
		if m.values.decor[i].target == m.links[m.link] {
			m.values.selected = i
			m.search = ""
			m.revealValue()
			return
		}
	}
}
func (m *model) referenceAt(row, x int) bool {
	for i, d := range m.values.decor {
		if d.target.name == "" || i >= len(m.values.parts) || len(m.values.parts[i]) == 0 {
			continue
		}
		p := m.values.parts[i][0]
		if p.line == row && x >= p.left-2 && x < p.left {
			if id := slices.Index(m.links, d.target); id >= 0 {
				m.link = id
				return true
			}
		}
	}
	return false
}

package main

import (
	"fmt"
	"strings"
	"unicode/utf8"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"
)

type option struct{ label, value string }
type control struct {
	label, text string
	choices     []option
	pos         int
}

func entry(label, text string) control { return control{label: label, text: text, pos: len(text)} }
func toggle(label string, on bool) control {
	value := "Off"
	if on {
		value = "On"
	}
	return control{label: label, text: value, choices: []option{{"Off", "Off"}, {"On", "On"}}}
}

type dialog struct {
	forwardKey                         string
	plan                               releasePlan
	cancel                             func()
	ops                                []mutation
	draft                              *edited
	change                             workloadChange
	id                                 int
	kind, title, accept, hint, problem string
	fields                             []control
	items                              []option
	list                               bool
	focus, index                       int
	loading                            bool
	anchorX, anchorY                   int
	lines                              []string
	scroll                             int
}

func (m *model) push(d dialog) {
	m.sequence++
	d.id = m.sequence
	if d.accept == "" {
		d.accept = "Apply"
	}
	m.dialogs = append(m.dialogs, d)
	m.notice = ""
}
func (m *model) pop() {
	if cancel := m.topDialog().cancel; cancel != nil {
		cancel()
	}
	m.dialogs = m.dialogs[:len(m.dialogs)-1]
}
func (m *model) topDialog() *dialog { return &m.dialogs[len(m.dialogs)-1] }
func (d dialog) buttons() int {
	if d.list {
		return len(d.fields) + 1
	}
	return len(d.fields)
}
func (d dialog) matches() []option {
	if !d.list || len(d.fields) == 0 || d.fields[0].text == "" {
		return d.items
	}
	needle := strings.ToLower(d.fields[0].text)
	var found []option
	for _, o := range d.items {
		if strings.Contains(strings.ToLower(o.label), needle) {
			found = append(found, o)
		}
	}
	return found
}

type dialogBox struct{ x, y, width, height, first, count, buttons int }

func (m model) box(d dialog) dialogBox {
	w := min(m.width-3, 68)
	if d.kind == "actions" || d.kind == "choice" {
		w = min(w, 44)
	}
	n := 0
	if d.list {
		n = max(1, min(10, len(d.items), m.height-5-len(d.fields)))
	}
	if len(d.lines) > 0 {
		n = min(m.height-5-len(d.fields), len(d.displayLines(w)))
	}
	h := 5 + len(d.fields) + n
	x, y := (m.width-w)/2, (m.height-h)/2
	if d.anchorY > 0 {
		x = min(d.anchorX, m.width-w-1)
		y = min(d.anchorY, m.height-h)
	}
	first := max(0, d.index-n+1)
	if len(d.lines) > 0 {
		first = min(d.scroll, max(0, len(d.displayLines(w))-n))
	}
	return dialogBox{max(0, x), max(0, y), w, h, first, n, h - 2}
}
func (d dialog) choiceLabel(c control) string {
	for _, o := range c.choices {
		if o.value == c.text {
			return o.label
		}
	}
	return c.text
}

const labelWidth = 14

func (d dialog) displayLines(width int) []string {
	if len(d.lines) == 0 {
		return nil
	}
	return wrapText(strings.Join(d.lines, "\n"), width-4)
}
func (d dialog) render(b dialogBox) []string {
	body := d.displayLines(b.width)
	w := b.width - 2
	border := func(s string) string { return cell("1;36", s, len(s)) }
	bar := border("|")
	surround := func(s string) string { return bar + s + bar }
	lines := []string{border("+" + strings.Repeat("-", w) + "+"), surround(cell("1;30;46", " "+d.title, w-4) + cell("1;30;46", "[x] ", 4))}
	for i, c := range d.fields {
		style := "37;44"
		value := c.text
		space := w - labelWidth
		if len(c.choices) > 0 {
			value = "v " + d.choiceLabel(c)
		}
		if i == d.focus {
			style = "1;30;43"
			if len(c.choices) == 0 {
				value = c.text[:c.pos] + "|" + c.text[c.pos:]
				start := c.scroll(space)
				value = cellSlice(value, start, start+space-1)
			}
		}
		lines = append(lines, surround(cell("1;37", " "+c.label, labelWidth)+cell(style, " "+value, space)))
	}
	matches := d.matches()
	for i := b.first; i < b.first+b.count; i++ {
		text, style := "", "0"
		switch {
		case len(d.lines) > 0:
			text = body[i]
		case d.loading:
			text = "Loading..."
		case len(matches) == 0 && i == 0:
			text = "No matches"
		case i < len(matches):
			text = matches[i].label
			if i == d.index {
				style = "1;30;46"
				if d.focus == len(d.fields) {
					style = "1;30;43"
				}
			}
		}
		lines = append(lines, surround(cell(style, " "+text, w)))
	}
	hint, color := d.hint, "36"
	if len(body) > b.count {
		hint = fmt.Sprintf("%d/%d PgDn  %s", b.first+b.count, len(body), hint)
	}
	if d.list && len(matches) > b.count {
		hint = fmt.Sprintf("%d/%d  %s", d.index+1, len(matches), hint)
	}
	if hint == "" {
		hint = "Tab next   Enter accept   Esc cancel"
	}
	if d.problem != "" {
		hint = d.problem
		color = "1;31"
	}
	lines = append(lines, surround(cell(color, " "+hint, w)))
	button := func(i int, text string) string {
		style := "1;36"
		if d.focus == i {
			style = "1;30;43"
		}
		return cell(style, "[ "+text+" ]", 14)
	}
	if d.kind == "help" {
		lines = append(lines, surround(cell("0", "", w-14)+button(0, "Close")))
	} else {
		lines = append(lines, surround(cell("0", "", w-28)+button(d.buttons(), d.accept)+button(d.buttons()+1, "Cancel")))
	}
	return append(lines, border("+"+strings.Repeat("-", w)+"+"))
}

// Count terminal cells, because some characters use two. Remove styling before slicing the background so an overlay never splits an escape sequence.
func (m model) overlay(lines []string) string {
	if len(m.dialogs) == 0 {
		return strings.Join(lines, "\n")
	}
	w := m.width - 1
	for i, s := range lines {
		lines[i] = pad(ansi.Strip(s), w)
	}
	for _, parent := range m.dialogs[:len(m.dialogs)-1] {
		box := m.box(parent)
		for i, row := range parent.render(box) {
			base := lines[box.y+i]
			lines[box.y+i] = cellSlice(base, 0, box.x) + ansi.Strip(row) + cellSlice(base, box.x+box.width, w)
		}
	}
	d := m.dialogs[len(m.dialogs)-1]
	b := m.box(d)
	popup := d.render(b)
	for i, s := range lines {
		if i < b.y || i >= b.y+b.height {
			lines[i] = "\x1b[2m" + s + "\x1b[0m"
			continue
		}
		lines[i] = "\x1b[2m" + cellSlice(s, 0, b.x) + "\x1b[0m" + popup[i-b.y] + "\x1b[2m" + cellSlice(s, b.x+b.width, w) + "\x1b[0m"
	}
	return strings.Join(lines, "\n")
}

// Return the first visible cell of a field that keeps the caret in view.
func (c control) scroll(space int) int { return max(0, cells(c.text[:c.pos])-space+4) }

func (c *control) edit(k tea.KeyMsg) {
	_, before := utf8.DecodeLastRuneInString(c.text[:c.pos])
	_, after := utf8.DecodeRuneInString(c.text[c.pos:])
	switch k.Type {
	case tea.KeyLeft:
		c.pos -= before
	case tea.KeyRight:
		c.pos += after
	case tea.KeyHome, tea.KeyCtrlA:
		c.pos = 0
	case tea.KeyEnd, tea.KeyCtrlE:
		c.pos = len(c.text)
	case tea.KeyCtrlU:
		c.text = ""
		c.pos = 0
	case tea.KeyBackspace, tea.KeyCtrlH:
		c.text = c.text[:c.pos-before] + c.text[c.pos:]
		c.pos -= before
	case tea.KeyDelete:
		c.text = c.text[:c.pos] + c.text[c.pos+after:]
	case tea.KeyRunes, tea.KeySpace:
		text := printable(string(k.Runes))
		if k.Type == tea.KeySpace {
			text = " "
		}
		if len(c.text)+len(text) <= 512 {
			c.text = c.text[:c.pos] + text + c.text[c.pos:]
			c.pos += len(text)
		}
	}
}

func (d *dialog) toggleColumn() {
	if d.index >= len(d.items) {
		return
	}
	o := &d.items[d.index]
	if strings.HasPrefix(o.label, "[x]") {
		o.label = "[ ] " + o.value
	} else {
		o.label = "[x] " + o.value
	}
}

func (m *model) dialogKey(k tea.KeyMsg) tea.Cmd {
	d := m.topDialog()
	if k.Type == tea.KeyEsc || k.Type == tea.KeyCtrlC {
		m.pop()
		return nil
	}
	if m.width < 54 || m.height < 10 {
		return nil
	}
	if d.kind == "tunnels" && k.Type == tea.KeyCtrlD && d.index < len(d.items) {
		opt := d.items[d.index]
		if label, ok := strings.CutPrefix(opt.value, "start/"); ok {
			m.push(dialog{kind: "forgetForward", forwardKey: "forget/" + label, title: "Forget saved forward?", lines: []string{label}, accept: "Forget", focus: 1})
		} else {
			d.problem = "Stop this forward before removing it"
		}
		return nil
	}
	if d.kind == "views" && k.Type == tea.KeyCtrlD {
		items := d.matches()
		if d.index < len(items) {
			m.push(dialog{kind: "removeView", title: "Remove saved view?", lines: []string{items[d.index].value}, accept: "Remove", focus: 1})
		}
		return nil
	}
	if len(d.lines) > 0 && d.kind != "help" {
		b := m.box(*d)
		switch k.Type {
		case tea.KeyDown:
			d.scroll++
		case tea.KeyUp:
			d.scroll--
		case tea.KeyPgUp:
			d.scroll -= b.count
		case tea.KeyPgDown:
			d.scroll += b.count
		}
		d.scroll = max(0, min(d.scroll, len(d.displayLines(b.width))-b.count))
	}
	if d.kind == "help" {
		b := m.box(*d)
		count := len(d.displayLines(b.width))
		switch k.String() {
		case "enter", "?", "q":
			m.pop()
		case "up", "k":
			d.scroll--
		case "down", "j":
			d.scroll++
		case "home":
			d.scroll = 0
		case "end":
			d.scroll = count
		case "pgdown":
			d.scroll += m.box(*d).count
		case "pgup":
			d.scroll -= m.box(*d).count
		}
		d.scroll = max(0, min(d.scroll, count-b.count))
		return nil
	}
	if d.kind == "columns" && d.focus == 0 && k.Type == tea.KeySpace {
		d.toggleColumn()
		return nil
	}
	if d.kind == "actions" && d.focus == 0 && len(d.fields) == 0 && k.Type == tea.KeyRunes && len(k.Runes) == 1 {
		for i, item := range d.items {
			if strings.HasSuffix(item.label, "  "+k.String()) {
				d.index = i
				return m.submit()
			}
		}
	}
	n := d.buttons() + 2
	switch k.Type {
	case tea.KeyTab:
		d.focus = (d.focus + 1) % n
		return nil
	case tea.KeyShiftTab:
		d.focus = (d.focus + n - 1) % n
		return nil
	case tea.KeyEnter:
		if d.focus == n-1 {
			m.pop()
			return nil
		}
		if d.focus < len(d.fields) && len(d.fields[d.focus].choices) > 0 {
			m.dropdown()
			return nil
		}
		return m.submit()
	}
	if d.list {
		step := 0
		switch k.Type {
		case tea.KeyUp:
			step = -1
		case tea.KeyDown:
			step = 1
		case tea.KeyPgUp:
			step = -m.box(*d).count
		case tea.KeyPgDown:
			step = m.box(*d).count
		}
		if step != 0 {
			d.index = clamp(d.index+step, len(d.matches()))
			d.problem = ""
			return nil
		}
	}
	if d.focus < len(d.fields) {
		c := &d.fields[d.focus]
		if len(c.choices) > 0 {
			if k.Type == tea.KeySpace || k.Type == tea.KeyDown || k.Type == tea.KeyUp {
				m.dropdown()
			}
			return nil
		}
		old := c.text
		c.edit(k)
		if c.text != old {
			d.index = 0
			d.problem = ""
		}
	} else if d.list && d.focus == len(d.fields) {
		switch k.String() {
		case "j":
			d.index = clamp(d.index+1, len(d.matches()))
		case "k":
			d.index = max(0, d.index-1)
		case "home":
			d.index = 0
		case "end":
			d.index = max(0, len(d.matches())-1)
		case " ":
			return m.submit()
		}
	} else {
		switch k.Type {
		case tea.KeyLeft, tea.KeyRight:
			d.focus = d.buttons() + 1 - (d.focus - d.buttons())
		case tea.KeySpace:
			if d.focus == n-1 {
				m.pop()
				return nil
			}
			return m.submit()
		}
	}
	return nil
}
func (m *model) dropdown() {
	parent := m.topDialog()
	c := parent.fields[parent.focus]
	b := m.box(*parent)
	d := dialog{anchorX: b.x + labelWidth + 1, anchorY: b.y + 3 + parent.focus, kind: "choice", title: c.label, items: c.choices, list: true, accept: "Choose", hint: "Up/down select   Enter choose   Esc back"}
	if len(d.items) > 8 {
		d.fields = []control{entry("Search", "")}
	}
	for i, o := range d.items {
		if o.value == c.text {
			d.index = i
		}
	}
	m.push(d)
}

func (m *model) dialogMouse(e tea.MouseMsg) tea.Cmd {
	if m.width < 54 || m.height < 10 {
		return nil
	}
	d := m.topDialog()
	b := m.box(*d)
	x, y := e.X-b.x, e.Y-b.y
	if x < 0 || x >= b.width || y < 0 || y >= b.height {
		if e.Button == tea.MouseButtonLeft && (d.kind == "actions" || d.kind == "choice") {
			m.pop()
		}
		return nil
	}
	if e.Button == tea.MouseButtonWheelUp || e.Button == tea.MouseButtonWheelDown {
		if d.list || len(d.lines) > 0 {
			key := tea.KeyDown
			if e.Button == tea.MouseButtonWheelUp {
				key = tea.KeyUp
			}
			return m.dialogKey(tea.KeyMsg{Type: key})
		}
		return nil
	}
	if e.Button != tea.MouseButtonLeft {
		return nil
	}
	switch {
	case y == 1 && x >= b.width-5:
		m.pop()
	case y == b.buttons && x >= b.width-15:
		m.pop()
	case y == b.buttons && x >= b.width-29 && d.kind != "help":
		d.focus = d.buttons()
		return m.submit()
	case y >= 2 && y < 2+len(d.fields):
		d.focus = y - 2
		c := &d.fields[d.focus]
		if len(c.choices) > 0 {
			m.dropdown()
		} else {
			c.pos = byteAt(c.text, x-labelWidth-2+c.scroll(b.width-2-labelWidth))
		}
	case d.list && y >= 2+len(d.fields) && y < 2+len(d.fields)+b.count:
		index := b.first + y - 2 - len(d.fields)
		if index >= len(d.matches()) {
			return nil
		}
		d.index = index
		d.focus = len(d.fields)
		if d.kind == "columns" {
			d.toggleColumn()
			return nil
		}
		return m.submit()
	}
	return nil
}

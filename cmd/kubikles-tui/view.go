package main

import (
	"fmt"
	"slices"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
)

func (m model) sideWidth() int { return max(12, min(m.side, m.width-35)) }

const help = `DIALOGS AND MENUS
 m / F2       Actions or right-click a resource
 Ctrl+P       Search actions
 b            Choose table columns
 D            Compare two resources
 ,            Session preferences
 Tab / Shift+Tab   Cycle local controls
 Enter / Esc  Accept or close the top window
 Ctrl+U       Clear a text field
 v            Open saved views
 / in viewer  Find text, n/N next or previous
 L            Container and log options

NAVIGATION
 Tab          Switch between menu and list
 Up/down j/k  Move selection
 Left/right   Collapse or expand a group
 Enter        Open item or use selected namespace
 Esc          Back or clear filter
 PgUp/PgDn    Move one page
 Home/End     First or last item

RESOURCES
 :            Jump by name (try dep or ser)
 1 / 2        Pods / Deployments
 n / N / a    Type or select namespace / toggle all
 C            Choose context
 s / S        Next sort column / reverse
 + / -        Grow or shrink sidebar
 p / R        Pause refresh / rediscover CRDs
 G / M / P    Global search / pod metrics / forwards
 U / H        Cluster capacity / pod history (1h)
 E / A        Event timeline / check my access
 Y            Colour theme
 Ctrl+T/N/W   New / next / close working tab
 T            List working tabs
 Space        Mark a row for merged logs or deletion
 d            Dependency blocks
 t / Space    Tree toggle / fold selected block
 h/l          Pan blocks left/right
 Left/right   Change inspector tab
 [ ] Enter    Choose and follow reference
 Esc          Close inspector or return from reference
 /            Filter by name or status, then Enter
 f            Toggle favourite resource type
 r            Refresh snapshot
 y            Inspect YAML
 l            Pod logs (last 200 lines)
 c            Next container in logs
 F / End      Toggle live stream / resume tail
 g / x        Filter, JSON, timezone / toggle plain
 Ctrl+Y       Copy filtered plain logs on macOS

MOUSE
 Click menu item to open. Click its left edge to star.
 Click a row to select. Click again for details.
 Scroll to move. Click the viewer title to return.

 q            Quit`

// Strip terminal control sequences from cluster data before styling.
func printable(s string) string {
	return strings.Map(func(r rune) rune {
		if r < 32 || r > 126 {
			return '?'
		}
		return r
	}, s)
}
func cell(style, s string, w int) string {
	if w <= 0 {
		return ""
	}
	s = printable(s)
	if w < 3 && len(s) > w {
		s = s[:w]
	}
	if len(s) > w {
		s = s[:w-3] + "..."
	}
	return fmt.Sprintf("\033[%sm%-*s\033[0m", style, w, s)
}
func (m model) content() []string { return wrapText(m.body, max(51, m.width-3)) }
func wrapText(body string, w int) []string {
	var lines []string
	for _, line := range strings.Split(strings.TrimSuffix(body, "\n"), "\n") {
		line = printable(line)
		for len(line) > w {
			lines = append(lines, line[:w])
			line = line[w:]
		}
		lines = append(lines, line)
	}
	return lines
}
func (m model) View() string {
	if m.width < 54 || m.height < 10 {
		if len(m.dialogs) > 0 {
			return "Resize to 54x10 or press Esc to cancel."
		}
		return "Resize to 54x10 or larger. q quits."
	}
	w := m.width - 1
	var out []string
	line := func(style, s string) { out = append(out, cell(style, " "+s, w)) }
	mouse := "Mouse --"
	if m.keyboard {
		mouse = "Keyboard"
	} else if m.mouse {
		mouse = "Mouse OK"
	}
	if m.paused {
		mouse = "Paused"
	} else if m.refreshing {
		mouse = "Updating"
	}
	caption := fmt.Sprintf("%s (%d)", m.title(m.kind), len(m.rows))

	if len(m.marked) > 0 {
		caption += fmt.Sprintf(" %d marked", len(m.marked))
	}
	if m.filter != "" {
		caption += " /" + m.filter
	}
	if m.kind == "Pods" && m.unhealthy > 0 {
		caption += fmt.Sprintf(" %d unhealthy", m.unhealthy)
	}
	if m.page != "" && m.tab < 0 {
		line("1;30;46", m.page+"   /   "+m.cluster+"   /   "+m.namespace)
	} else if m.page != "" && m.page != "Help" {
		var bar strings.Builder
		for _, t := range m.tabBar() {
			color := "30;46"
			if m.tab >= 0 && m.tab < len(m.tabs()) && t.name == m.tabs()[m.tab] {
				color = "1;30;43"
			}
			bar.WriteString(cell(color, t.label, len(t.label)))

		}
		out = append(out, bar.String())
	} else {
		var bar strings.Builder
		used := 0
		for _, t := range m.toolbar() {
			style := "1;30;46"
			if t.name == "C" {
				style = "1;37;44"
			}
			if t.name == "N" {
				style = "1;30;42"
			}
			if t.name == "m" {
				style = "1;30;43"
				if m.allowWrites && m.client != nil {
					style = "1;37;41"
				}
			}
			bar.WriteString(cell(style, t.label, len(t.label)))
			used += len(t.label)
		}
		out = append(out, bar.String()+cell("1;30;46", " "+caption+"  "+mouse, w-used))
	}
	footer := "? help  Tab menu  / filter  Enter open  y YAML  l logs  r refresh  q quit"
	if m.page != "" {
		page := m.wrapped
		title := "< Back   /   " + m.page
		if m.inLogs() && m.logView.live != nil {
			if m.logView.hold {
				title += " [PAUSED]"
			} else {
				title += " [LIVE]"
			}
		}
		if len(m.rows) > 0 && m.page != "Help" && m.page != "Metrics" && m.page != "Cluster capacity" && m.page != "Issues" && m.page != "Access check" && m.page != "Permissions" {
			title += "   /   " + m.rows[m.selected].name
		}
		line("1;36", title)
		for i := m.offset; i < m.offset+m.capacity(); i++ {
			text := ""
			if i < len(page) {
				text = page[i]
			}
			if m.inLogs() && i < len(m.logView.styled) && (m.search == "" || i != m.match) {
				out = append(out, m.logView.styled[i])
				continue
			}
			if m.search != "" && i == m.match {
				line("1;30;43", text)
			} else {
				style := "0"
				if strings.HasPrefix(text, "-- ") {
					style = "1;36"
				}
				if m.page == "Metrics" && strings.Contains(text, "|") {
					style = "36"
				}
				if m.blocks() && i < len(m.graph.canvas.styled) {
					out = append(out, m.graph.canvas.styled[i])
					continue
				}
				if m.page == "Comparison" {
					switch {
					case strings.HasPrefix(text, "+"):
						style = "32"
					case strings.HasPrefix(text, "-"):
						style = "31"
					case strings.HasPrefix(text, "@@"):
						style = "36"
					}
				}
				line(style, text)
			}
		}
		line("36", fmt.Sprintf("Lines %d-%d of %d", m.offset+1, min(m.offset+m.capacity(), len(page)), len(page)))
		hint := ""
		if m.page != "Help" {
			hint = "Left/right tabs   " + m.cluster + " / " + m.namespace
		}
		if m.tab < 0 {
			hint = "Esc back   / find   PgUp/PgDn scroll"
		}
		if m.page == "Cluster capacity" || m.page == "Prometheus history" {
			hint = "r refresh   Esc back   / find"
		}
		if len(m.links) > 0 {
			l := m.links[m.link]
			hint = fmt.Sprintf("[ ] Enter  %d/%d  %s / %s", m.link+1, len(m.links), l.kind, l.name)
		}
		if m.blocks() {
			hint = m.graph.selectionHint()
			if m.graph.pan > 0 {
				hint = "< " + hint
			}
			if m.graph.pan < m.graph.canvas.limit {
				hint = "> " + hint
			}
		}
		line("33", hint)
		footer = "Esc back  j/k scroll  PgUp/PgDn page  q quit"
		if strings.HasPrefix(m.page, "Logs") {
			footer = "F live  g filters  x colour  Ctrl+Y copy  L options  / find  End follow  Esc back"
		}
		if m.page == "Dependencies" {
			footer = "Arrows move  Space fold  Enter inspect  h/l pan  t tree/blocks  Esc back"
		}
		if m.page == "Details" {
			footer = "Esc back  arrows tabs  y YAML  l logs  d blocks  q quit"
		}
	} else {
		items := m.menu()
		sideWidth := m.sideWidth()
		right := w - sideWidth
		cols := m.columns(right)
		out = append(out, cell("1;36", " RESOURCES", sideWidth)+m.renderCells(cols, nil, "1;36"))
		for i := 0; i < m.capacity(); i++ {
			left, label, style, text := "0", "", "0", ""
			if j := i + m.menuTop; j < len(items) {
				item := items[j]
				label = "   " + m.title(item.label)
				if item.group == "" {
					left = "1;36"
					label = " - " + item.label
					if m.collapsed[item.label] {
						label = " + " + item.label
					}
				} else {
					if item.group != "Favourites" && slices.Contains(m.favourites, item.label) {
						left = "33"
						label = " * " + m.title(item.label)
					}
					if item.label == m.kind {
						left = "1;36"
						label = ">" + label[1:]
					}
				}
				if m.sidebar && j == m.cursor {
					left = "1;7"
				}
			}
			if j := i + m.top; j < len(m.rows) {
				r := m.rows[j]
				if j == m.selected {
					style = "36"
					if !m.sidebar {
						style = "1;37;44"
					}
				}
				if m.marked[r.id()] {
					r.name = "* " + r.name
					style += ";33"
				}
				text = m.renderCells(cols, &r, style)
			} else {
				text = cell("0", "", right)
			}
			out = append(out, cell(left, label, sideWidth)+text)
		}
		name, detail := "No matching resources", ""
		if m.loading {
			name = "Loading " + m.kind + "..."
		} else if m.problem != "" {
			name = m.problem
			detail = "Press r to retry"
		} else if len(m.rows) > 0 {
			r := m.rows[m.selected]
			name = r.name
			if r.ns != "" {
				name = r.ns + "/" + r.name
			}
			detail = r.detail
		}
		line("1", name)
		if m.sidebar {
			item := items[m.cursor]
			detail = item.group + " / " + m.title(item.label)
		}

		line("36", detail)
		if m.sidebar {
			footer = "? help  Tab list  Enter open  f star  : jump  n namespace  q quit"
		}
		if m.kind != "Pods" && !m.sidebar {
			footer = "? help  Tab menu  / filter  Enter open  y YAML  r refresh  q quit"
		}

	}
	if m.width < 81 {
		switch {
		case m.blocks():
			footer = "Arrows move  Space fold  t tree  Esc back"
		case m.inLogs():
			footer = "F live  g filter  x plain  Ctrl+Y copy  Esc back"
		case m.page != "":
			footer = "Esc back   / find   PgUp/PgDn scroll"
		default:
			footer = "? help  Tab menu  / filter  Enter open  q quit"
		}
	}
	if m.writing {
		footer = "Change in progress   " + footer
	}
	if m.notice != "" {
		footer = m.notice
	}
	line("7", "[m] "+footer)
	if m.inLogs() && len(m.dialogs) == 0 && m.theme != "" {
		for i := range out {
			if i < 2 || i >= m.height-3 {
				out[i] = m.applyTheme(out[i])
			}
		}
		return strings.Join(out, "\n")
	}
	return m.applyTheme(m.overlay(out))
}

type tabButton struct {
	x           int
	name, label string
}

func (m model) tabBar() []tabButton {
	names := m.tabs()
	var buttons []tabButton
	x := 0
	for _, name := range names {
		label := " " + name + " "
		if m.width < 90 && len(names) > 5 {
			short := map[string]string{"Details": "Info", "Containers": "Ctr", "Environment": "Env", "Volumes": "Vol", "Events": "Evt", "Dependencies": "Deps"}
			if alias := short[name]; alias != "" {
				label = " " + alias + " "
			}
		}
		buttons = append(buttons, tabButton{x, name, label})
		x += len(label)
	}
	return buttons
}

// The same bounds drive rendering and mouse hit testing.
func (m model) toolbar() []tabButton {
	var buttons []tabButton
	x := 0
	add := func(action, label string) {
		label = " " + printable(label) + " "
		buttons = append(buttons, tabButton{x, action, label})
		x += len(label)
	}
	menu := "Menu"
	if m.allowWrites && m.client != nil {
		menu = "WRITE"
	}
	add("m", menu)
	if len(m.workspaces) > 1 {
		add("T", fmt.Sprintf("%d/%d", m.active+1, len(m.workspaces)))
	}
	ns := m.namespace
	if ns == "*" {
		ns = "All"
	}
	size := min(32, max(6, (m.width-50-x)/2))
	short := func(s string) string {
		s = printable(s)
		if len(s) > size {
			return s[:(size-3)/2] + "..." + s[len(s)-(size-2)/2:]
		}
		return s
	}
	if m.width < 70 || m.width-x < 55 {
		add("C", "Cluster "+short(m.cluster))
		add("N", "NS "+short(ns))
	} else {
		add("C", "Cluster [C] "+short(m.cluster)+" v")
		add("N", "Namespace [N] "+short(ns)+" v")
	}
	if m.width-x > 42 {
		add("/", "Filter")
		add(",", "Settings")
	}
	return buttons
}

func (m *model) shortcut(key string) tea.Cmd {
	switch key {
	case "ctrl+p":
		m.actions(0, 0)
		d := m.topDialog()
		d.title = "Search actions"
		d.fields = []control{entry("Search", "")}
		return nil
	case "T":
		return m.tabCommand("tabs")
	case "C":
		return m.picker("Context")
	case "N":
		return m.picker("Namespace")
	case "/":
		return m.openDialog("filter")
	case ",":
		return m.openDialog("settings")
	case "?":
		return m.openDialog("help")
	case "L":
		return m.openDialog("logOptions")
	default:
		m.actions(0, 1)
	}
	return nil
}

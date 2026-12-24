package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/rest"

	"kubikles/pkg/k8s"
)

type model struct {
	selection                    textSelection
	values                       valueSelection
	theme                        string
	forwards                     []forward
	forwardError                 string
	restoreForwards              bool
	workspaces                   []workspace
	active                       int
	metricScope                  string
	samples                      []sample
	life                         *lifetime
	tunnels                      []*tunnel
	logView                      logView
	marked                       map[string]bool
	autoScope                    bool
	scopes                       map[string]string
	graph                        diagram
	returnGraph                  *model
	hidden                       map[string]map[string]bool
	dialogs                      []dialog
	sequence, tickID, match      int
	search, viewsError           string
	saved                        []savedView
	previous, noTime, reloadLogs bool
	allowWrites, writing         bool

	client                           *k8s.Client
	api                              *rest.RESTClient
	cluster, namespace, lastNS, kind string
	custom                           map[string]resource
	sections                         []section
	interval                         time.Duration
	request                          int
	loading, refreshing, paused      bool
	problem, notice                  string

	width, height, side      int
	sidebar, mouse, keyboard bool
	cursor, menuTop          int
	favourites               []string
	path                     string
	collapsed                map[string]bool

	all, rows                 []row
	selected, top, unhealthy  int
	target, targetNS, sortCol string
	reverse                   bool
	filter                    string

	page, body                   string
	wrapped                      []string
	tab, offset, container, link int
	history, links               []location
}

type menuItem struct{ label, group string }

func resolve(input string) string {
	input = strings.ToLower(strings.TrimSpace(input))
	if input == "" {
		return ""
	}
	if name, ok := map[string]string{"svc": "Services", "ds": "DaemonSets", "sts": "StatefulSets", "ns": "Namespaces", "no": "Nodes", "po": "Pods"}[input]; ok {
		return name
	}
	if q, ok := map[string]string{"deploy": "Deployments", "pvc": "PVCs", "pv": "PVs", "cm": "ConfigMaps", "crds": "Definitions", "ctx": "Contexts", "rs": "ReplicaSets"}[input]; ok {
		return q
	}
	match := ""
	for _, g := range groups {
		for _, s := range g.items {
			if strings.ToLower(s) == input {
				return s
			}
			if strings.HasPrefix(strings.ToLower(s), input) {
				if match != "" {
					return ""
				}
				match = s
			}
		}
	}
	return match
}

func (m model) menu() []menuItem {
	var items []menuItem
	add := func(group string, names []string) {
		if len(names) == 0 {
			return
		}
		items = append(items, menuItem{group, ""})
		if !m.collapsed[group] {
			for _, name := range names {
				items = append(items, menuItem{name, group})
			}
		}
	}
	var favourites []string
	for _, key := range m.favourites {
		if _, ok := m.custom[key]; ok || !strings.HasPrefix(key, "cr:") {
			favourites = append(favourites, key)
		}
	}
	add("Favourites", favourites)
	for _, g := range groups {
		add(g.title, g.items)
	}
	for _, g := range m.sections {
		add(g.title, g.items)
	}
	return items
}

func (m *model) focus(kind string) {
	for i, item := range m.menu() {
		if item.label == kind {
			m.cursor = i
			return
		}
	}
}

func (m *model) star(kind string) {
	if i := slices.Index(m.favourites, kind); i >= 0 {
		m.favourites = slices.Delete(m.favourites, i, i+1)
	} else {
		m.favourites = append(m.favourites, kind)
	}
	m.focus(kind)
	if m.client == nil {
		return
	}
	if m.path != "" && os.MkdirAll(filepath.Dir(m.path), 0700) == nil {
		if os.WriteFile(m.path, []byte(strings.Join(m.favourites, "\n")), 0600) == nil {
			return
		}
	}
	m.notice = "Cannot save favourites. Changes apply to this session only."
}

func (m *model) open(kind string) tea.Cmd {
	m.returnGraph = nil
	m.links, m.link = nil, 0
	if kind != m.kind {
		m.sortCol = ""
		m.reverse = false
		m.filter = ""
	}
	m.marked = nil
	m.kind = kind
	m.target = ""
	m.targetNS = ""
	m.sidebar = false
	m.focus(kind)
	m.selected, m.top = 0, 0
	m.all, m.rows = nil, nil
	m.unhealthy = 0
	m.problem, m.page = "", ""
	m.loading = true
	m.refreshing = false
	m.request++
	return m.fetch()
}

func (m model) capacity() int          { return max(1, m.height-5) }
func clamp(pos, n int) int             { return max(0, min(pos, n-1)) }
func scroll(top, pos, n, size int) int { return max(0, pos-size+1, min(top, pos, n-size)) }
func (m model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	oldWidth, oldBody := m.width, m.body
	oldNS, oldCluster := m.namespace, m.cluster
	oldPage, oldHeight := m.page, m.height
	cmd := m.update(msg)
	if oldWidth != m.width && m.page == "Details" && len(m.rows) > 0 && len(m.values.fields) > 0 {
		old := m.values
		ref := location{}
		if len(m.links) > 0 {
			ref = m.links[m.link]
		}
		m.renderInspector(m.rows[m.selected])
		m.link = max(0, slices.Index(m.links, ref))
		if old.selected >= 0 {
			f := old.fields[old.selected]
			for i, g := range m.values.fields {
				if oldBody[f.start:f.end] == m.body[g.start:g.end] && old.decor[old.selected] == m.values.decor[i] {
					m.values.selected = i
					if i == old.selected {
						break
					}
				}
			}
		}
	}
	if !m.selectable() || oldPage != m.page || oldBody != m.body {
		m.selection = textSelection{}
	}
	if m.selectable() && (m.width != oldWidth || m.selection.rows == nil) {
		m.selection.layout(m.body, max(51, m.width-3))
		if m.selection.active {
			m.offset = scroll(m.offset, m.selection.rowAt(m.selection.head.start), len(m.selection.rows), m.capacity())
		}
	}
	if m.page == "" || m.request != m.values.request {
		m.values = valueSelection{}
	}
	if len(m.values.fields) > 0 {
		if m.width != oldWidth || m.values.parts == nil {
			m.values.layout(m.body, max(51, m.width-3))
		}
		if m.width != oldWidth || m.height != oldHeight {
			m.revealValue()
		}
	}
	if oldNS != m.namespace && oldCluster == m.cluster && m.returnGraph == nil {
		m.rememberScope()
	}
	if !m.inLogs() {
		m.stopFeed()
	}
	if m.inLogs() && m.logView.raw != "" {
		if oldWidth != m.width {
			m.formatLog()
		}
	} else if m.blocks() {
		m.drawBlocks()
	} else if m.width != oldWidth || m.body != oldBody || (m.page != "" && m.wrapped == nil) {
		m.wrapped = nil
		if m.page != "" {
			m.wrapped = m.content()
		}
	}
	items := m.menu()
	m.cursor = clamp(m.cursor, len(items))
	m.menuTop = scroll(m.menuTop, m.cursor, len(items), m.capacity())
	m.selected = clamp(m.selected, len(m.rows))
	m.top = scroll(m.top, m.selected, len(m.rows), m.capacity())
	if m.page != "" {
		m.offset = max(0, min(m.offset, len(m.wrapped)-m.capacity()))
	}
	return m, cmd
}

func (m *model) update(msg tea.Msg) tea.Cmd {
	key := ""
	switch e := msg.(type) {
	case tea.WindowSizeMsg:
		m.width, m.height = e.Width, e.Height
		m.graph.reveal = true
		return nil
	case catalog:
		m.setCatalog(e)
		return nil
	case edited:
		m.review(e)
		return nil
	case releaseResult:
		m.writing = false
		if e.err != nil {
			m.push(dialog{kind: "help", title: e.plan.action + " failed / " + e.plan.name, lines: []string{e.err.Error()}, hint: "Refresh to verify release status"})
			return nil
		}
		m.notice = e.plan.action + " completed / " + e.plan.name
		if m.kind == "Releases" && m.page == "" && len(m.dialogs) == 0 {
			return m.refresh()
		}
		return nil
	case mutationResult:
		m.writing = false
		m.notice = fmt.Sprintf("%d changes accepted", e.count)
		if e.err != nil && e.op.draft != nil {
			m.retryEdit(*e.op.draft, e.err)
			return nil
		}
		if e.err != nil {
			m.push(dialog{kind: "help", title: m.notice, lines: []string{e.err.Error()}, hint: "Stopped at first error. Esc close, r refresh."})
			return nil
		}
		m.marked = nil
		if m.page == "" && len(m.dialogs) == 0 {
			return m.refresh()
		}
		return nil
	case changeResult:
		m.writing = false
		if e.err != nil {
			m.push(dialog{kind: "help", title: "Change failed / refresh before retrying", lines: wrapText(e.err.Error(), min(62, max(40, m.width-8))), hint: "Esc close"})
			return nil
		}
		m.notice = e.change.action + " accepted for " + e.change.name
		if m.cluster == e.change.cluster && m.kind == e.change.kind && m.page == "" && len(m.dialogs) == 0 {
			return m.refresh()
		}
		return nil
	case pickerResult:
		if len(m.dialogs) > 0 && m.topDialog().id == e.id {
			d := m.topDialog()
			d.loading = false
			d.items = e.options
			if d.kind == "global" {
				d.hint = "Type to filter   Enter open"
			}
			if e.err != nil {
				if d.kind != "global" {
					d.items = nil
				}
				d.problem = e.err.Error()
			}
		}
		return nil
	case pulse:
		if e.id != m.tickID {
			return nil
		}
		if !m.paused && len(m.dialogs) == 0 && !m.loading && !m.refreshing {
			if m.page == "" || m.page == "Metrics" {
				return tea.Batch(m.timer(), m.refresh())
			}
			if m.logView.live == nil && !m.logView.hold && m.reloadLogs && strings.HasPrefix(m.page, "Logs /") && m.body != "Loading..." {
				return tea.Batch(m.timer(), m.loadLogs())
			}
		}
		return m.timer()
	case result:
		if m.autoScope && e.request == m.request && m.kind == "Pods" {
			m.autoScope = false
			if m.namespace == "*" && denied(e.err) {
				m.namespace = "default"
				m.notice = "All namespaces denied. Using default. Press n to enter a namespace."
				return m.open("Pods")
			}
		}
		m.accept(e)
		if m.page == "Metrics" {
			m.body = m.dashboard()
		}
		if m.returnGraph != nil && e.request == m.request {
			if m.notice == "" && m.problem == "" && len(m.rows) > 0 {
				return m.show("Details")
			}
			m.page = "Unavailable"
			m.body = m.problem + " " + m.notice
			m.tab = 0
		}
		return nil
	case expansion:
		m.applyExpansion(e)
		return nil
	case document:
		if e.request == m.request && m.page == e.page {
			if e.nodes != nil {
				e.linkCustom(m.custom)
			}
			m.body = e.body
			m.links = e.links
			if e.nodes != nil {
				m.graph = diagram{reveal: true, source: e.source, offsets: map[string]int{}, nodes: e.nodes, folded: map[int]bool{}}
			}
		}
		return nil
	case restoreTunnels:
		return m.restoreSaved()
	case tunnelExit:
		m.tunnels = slices.DeleteFunc(m.tunnels, func(t *tunnel) bool { return t == e.t })
		m.notice = "Stopped " + e.t.label
		if e.err != nil {
			m.notice = e.err.Error()
		}
		return nil
	case shellExit:
		if e.err != nil {
			m.notice = e.err.Error()
		}
		return nil
	case feedback:
		m.notice = string(e)
		return nil
	case batch:
		return m.receive(e)
	case olderLines:
		if e.id == m.request && m.inLogs() {
			m.logView.older = false
			if e.err != nil {
				m.notice = e.err.Error()
			} else if e.text == "" {
				m.notice = "Beginning of logs"
			} else {
				n := len(m.wrapped)
				m.logView.raw = strings.TrimSuffix(e.text, "\n") + "\n" + m.logView.raw
				m.formatLog()
				m.offset += len(m.wrapped) - n
			}
		}
		return nil
	case logs:
		if e.request == m.request && strings.HasPrefix(m.page, "Logs") {
			m.body = e.text
			m.logView.raw = e.text
			if e.err != nil {
				m.logView.raw = ""
				m.body = e.err.Error()
			} else if m.body == "" {
				m.body = "No logs"
			} else {
				m.formatLog()
				m.offset = 1 << 30
			}
		}
		return nil
	case tea.KeyMsg:
		if e.Type == tea.KeyCtrlQ {
			return m.quit()
		}
		if len(m.dialogs) > 0 {
			return m.dialogKey(e)
		}
		key = e.String()
		m.notice = ""
		if handled, cmd := m.selectionKey(key); handled {
			return cmd
		}
		if len(m.values.fields) > 0 {
			m.values.clicked = -1
			switch key {
			case "down", "j":
				m.moveValue(1)
				return nil
			case "up", "k":
				m.moveValue(-1)
				return nil
			case "pgup", "pgdown", "home", "end", "/":
				m.values.selected = -1
			}
		}
		if key == "ctrl+c" {
			return m.quit()
		}

	case tea.MouseMsg:
		if m.keyboard {
			return nil
		}
		if len(m.dialogs) == 0 && e.Action == tea.MouseActionPress && e.Button == tea.MouseButtonLeft && e.Y >= 2 && e.Y < 2+m.capacity() && m.referenceAt(e.Y-2+m.offset, e.X-1) {
			return m.follow()
		}
		if len(m.dialogs) == 0 && m.dragText(e) {
			return nil
		}
		if e.Action != tea.MouseActionPress {
			return nil
		}
		m.mouse = true
		if len(m.dialogs) > 0 {
			return m.dialogMouse(e)
		}
		if !m.selection.active && len(m.values.fields) > 0 && e.Y >= 2 && e.Y < m.height-3 && (e.Button == tea.MouseButtonLeft || e.Button == tea.MouseButtonRight) {
			m.notice = ""
			m.clickValue(m.offset+e.Y-2, e.X-1, time.Now(), e.Button == tea.MouseButtonRight)
			if e.Button == tea.MouseButtonLeft {
				return nil
			}
		}
		if m.blocks() && (e.Button == tea.MouseButtonLeft || e.Button == tea.MouseButtonRight) && e.Y >= 2 && e.Y < m.height-3 {
			selected := m.graph.hit(e.X-1+m.graph.pan, m.offset+e.Y-2)
			if selected >= 0 {
				if e.Button == tea.MouseButtonRight {
					m.graph.cursor = selected
					m.actions(e.X, e.Y)
					return nil
				}
				if m.graph.cursor == selected {
					return m.moveBlock("enter")
				}
				m.graph.cursor = selected
				return m.moveBlock("")
			}
			return nil
		}
		if e.Button == tea.MouseButtonRight {
			if m.page == "" && e.X >= m.sideWidth() && e.Y >= 2 && e.Y-2 < m.capacity() && m.top+e.Y-2 < len(m.rows) {
				m.selected = m.top + e.Y - 2
				m.sidebar = false
			}
			m.actions(e.X, e.Y)
			return nil
		}
		if e.Button == tea.MouseButtonLeft {
			if m.page != "" && e.Y >= m.height-2 {
				return m.clickStrip(e.X, e.Y)
			}
			if m.page != "" && e.Y == m.height-3 && len(m.links) > 0 {
				return m.openDialog("references")
			}
			if e.Y == m.height-1 {
				m.actions(0, e.Y)
				return nil
			}
			if e.Y == 0 && m.page == "" {
				for _, button := range m.toolbar() {
					if e.X >= button.x && e.X < button.x+cells(button.label) {
						return m.shortcut(button.name)
					}
				}
				return nil
			}
		}
		i := e.Y - 2
		if m.page == "" {
			m.sidebar = e.X < m.sideWidth()
		}
		switch e.Button {
		case tea.MouseButtonWheelUp:
			if m.blocks() {
				return m.moveBlock("k")
			}
			key = "up"
		case tea.MouseButtonWheelDown:
			if m.blocks() {
				return m.moveBlock("j")
			}
			key = "down"
		case tea.MouseButtonLeft:
			if m.page == "" && e.Y == 1 && !m.sidebar {
				x := m.sideWidth()
				for _, col := range m.columns(m.width - 1 - x) {
					x += col.width
					if e.X < x {
						m.reverse = m.sortCol == col.key && !m.reverse
						m.sortCol = col.key
						m.applyFilter()
						break
					}
				}
				return nil
			}
			if m.page != "" {
				if e.Y == 0 && m.page != "Help" && m.tab >= 0 {
					for _, t := range m.tabBar() {
						if e.X >= t.x && e.X < t.x+len(t.label) {
							return m.show(t.name)
						}
					}
					return nil
				} else if e.Y == 1 {
					key = "esc"
				}
				break
			}
			if i < 0 || i >= m.capacity() {
				return nil
			}
			if m.sidebar {
				if m.menuTop+i >= len(m.menu()) {
					return nil
				}
				m.cursor = m.menuTop + i
				key = "enter"
				if e.X < 3 && m.menu()[m.cursor].group != "" {
					key = "f"
				}
			} else if m.top+i < len(m.rows) {
				if m.selected == m.top+i {
					key = "enter"
				} else {
					m.selected = m.top + i
				}
			}
		}
	}
	if m.page == "Dependencies" && !m.blocks() && key == "g" && len(m.links) > 0 {
		return m.follow()
	}
	if m.page == "Dependencies" && key == "t" {
		m.graph.tree = !m.graph.tree
		m.graph.reveal = true
		m.offset = 0
		m.wrapped = m.content()
		return nil
	}
	if m.blocks() {
		switch key {
		case "g", "up", "down", "left", "right", "j", "k", "h", "l", "enter", " ", "pgup", "pgdown", "home", "end":
			return m.moveBlock(key)
		}
	}
	switch key {
	case "m", "ctrl+p", "f2", ",", "?", "L":
		return m.shortcut(key)
	case "/":
		if m.page != "" {
			return m.openDialog("find")
		}
	case "n", "N":
		if m.page != "" && m.search != "" {
			step := 1
			if key == "N" {
				step = -1
			}
			m.find(m.search, step, false)
			return nil
		}
	}
	if key == "q" {
		m.notice = quitHint
		return nil
	}
	delta := map[string]int{"j": 1, "down": 1, "k": -1, "up": -1, "pgdown": m.capacity(), "pgup": -m.capacity(), "home": -1 << 30, "end": 1 << 30}[key]
	if m.inLogs() {
		if handled, cmd := m.logKey(key, delta); handled {
			return cmd
		}
	}
	if m.page != "" {
		m.offset += delta
		switch key {
		case "esc", "?":
			if m.returnGraph != nil {
				old := m.returnGraph
				m.stopFeed()
				m.returnGraph = nil
				m.request++
				m.kind, m.namespace, m.filter, m.sortCol, m.reverse = old.kind, old.namespace, old.filter, old.sortCol, old.reverse
				m.rows, m.all, m.selected, m.top, m.unhealthy, m.marked = old.rows, old.all, old.selected, old.top, old.unhealthy, old.marked
				m.page, m.body, m.graph, m.links, m.history = old.page, old.body, old.graph, old.links, old.history
				m.graph.reveal = true
				m.link, m.offset, m.tab, m.cursor, m.menuTop = old.link, old.offset, old.tab, old.cursor, old.menuTop
				m.problem, m.notice, m.search = old.problem, old.notice, old.search
				m.loading, m.refreshing = false, false
				return nil
			}
			m.page = ""
			m.search = ""
			m.links = nil
			m.link = 0
			m.body = ""
		case "left", "right", "tab", "shift+tab":
			if m.page != "Help" {
				return m.nextTab(key)
			}
		case "enter":
			if len(m.links) > 0 {
				return m.follow()
			}
		case "[":
			if len(m.links) > 0 {
				m.link = (m.link + len(m.links) - 1) % len(m.links)
				m.focusReference()
			}
		case "]":
			if len(m.links) > 0 {
				m.link = (m.link + 1) % len(m.links)
				m.focusReference()
			}
		case "r", "c":
			if key == "r" && (m.page == "Cluster capacity" || m.page == "Prometheus history") {
				return m.toolPage(m.page)
			}
			if m.page == "Metrics" {
				return m.refresh()
			}
			if strings.HasPrefix(m.page, "Logs") && len(m.rows) > 0 && len(m.rows[m.selected].containers) > 0 {
				if key == "c" {
					m.container = (m.container + 1) % len(m.rows[m.selected].containers)
				}
				return m.loadLogs()
			}
		case "y", "l", "d":
			if m.page != "Help" {
				return m.inspect(key)
			}
		}
		return nil
	}
	if m.sidebar {
		m.cursor += delta
	} else {
		m.selected += delta
	}
	if delta != 0 {
		return nil
	}
	switch key {
	case " ":
		if !m.sidebar && len(m.rows) > 0 {
			if m.marked == nil {
				m.marked = map[string]bool{}
			}
			id := m.rows[m.selected].id()
			if m.marked[id] {
				delete(m.marked, id)
			} else {
				m.marked[id] = true
			}
		}
	case "ctrl+t":
		return m.tabCommand("new")
	case "ctrl+w":
		return m.tabCommand("close")
	case "ctrl+n":
		return m.tabCommand("next")
	case "T":
		return m.tabCommand("tabs")
	case "G":
		return m.globalSearch()
	case "Y":
		m.themeDialog()
		return nil
	case "A":
		m.accessDialog()
		return nil
	case "E":
		if len(m.rows) > 0 && m.supportsGraph() {
			return m.toolPage("Timeline")
		}
	case "U":
		return m.toolPage("Cluster capacity")
	case "H":
		if m.kind == "Pods" && len(m.rows) > 0 {
			return m.toolPage("Prometheus history")
		}
	case "M":
		if m.kind == "Pods" {
			m.openMetrics()
		}
		return nil
	case "P":
		m.terminalDialog("tunnels")
		return nil
	case "D":
		m.compareDialog()
		return nil
	case "b":
		return m.openDialog("columns")
	case "s":
		m.cycleSort()
	case "S":
		if m.sortCol == "" {
			m.sortCol = "Name"
		}
		m.reverse = !m.reverse
		m.applyFilter()
	case "+", "=":
		m.side = min(m.sideWidth()+2, max(12, m.width-35))
	case "-":
		m.side = max(12, m.sideWidth()-2)
	case "p":
		m.paused = !m.paused
	case "a":
		if m.namespace == "*" {
			m.namespace = m.lastNS
			if m.namespace == "" {
				m.namespace = "default"
			}
		} else {
			m.lastNS = m.namespace
			m.namespace = "*"
		}
		m.filter = ""
		return m.open(m.kind)
	case "C":
		return m.picker("Context")
	case "N":
		return m.picker("Namespace")
	case "R":
		return m.discover
	case "tab", "shift+tab":
		m.sidebar = !m.sidebar
	case "esc":
		if len(m.marked) > 0 {
			m.marked = nil
			return nil
		}
		if m.sidebar {
			m.sidebar = false
		} else if m.filter != "" {
			m.filter = ""
			m.applyFilter()
		} else if len(m.history) > 0 {
			return m.back()
		}
	case "/":
		return m.openDialog("filter")
	case ":":
		return m.picker("Resource")
	case "n":
		return m.openDialog("namespace")
	case "v":
		return m.openDialog("views")
	case "1":
		return m.open("Pods")
	case "2":
		return m.open("Deployments")
	case "r":
		return m.refresh()
	case "f":
		kind := m.kind
		if m.sidebar {
			item := m.menu()[m.cursor]
			if item.group == "" {
				return nil
			}
			kind = item.label
		}
		m.star(kind)
	case "enter", "right", "left":
		if !m.sidebar {
			if key == "left" {
				m.sidebar = true
				return nil
			}
			return m.inspect("enter")
		}
		item := m.menu()[m.cursor]
		if item.group == "" {
			m.collapsed[item.label] = key == "left" || key == "enter" && !m.collapsed[item.label]
		} else if key == "left" {
			m.collapsed[item.group] = true
			m.focus(item.group)
		} else {
			return m.open(item.label)
		}
	case "l", "y", "d":
		if !m.sidebar {
			return m.inspect(key)
		}
	}
	return nil
}

const quitHint = "Press Ctrl+Q to quit"

// Ask before an exit that can interrupt a change or discard an edit.
func (m *model) quit() tea.Cmd {
	var lines []string
	if m.writing {
		lines = append(lines, "A change is in progress. If you quit now, its result is unknown. A Helm release can stay in a pending state.")
	}
	if slices.ContainsFunc(m.dialogs, func(d dialog) bool {
		return d.draft != nil || len(d.ops) > 0 && d.ops[0].draft != nil
	}) {
		lines = append(lines, "Your YAML edit is not applied. If you quit now, you lose it.")
	}
	if len(lines) == 0 {
		return m.exit()
	}
	if len(m.dialogs) == 0 || m.topDialog().kind != "quit" {
		m.push(dialog{kind: "quit", title: "Quit Kubikles?", lines: lines, accept: "Quit", focus: 1, hint: "Tab to Quit   Esc back"})
	}
	return nil
}
func (m *model) exit() tea.Cmd {
	m.stopFeed()
	return tea.Quit
}

func newModel(ns string) model {
	return model{side: 19, cluster: "DEMO", namespace: ns, kind: "Pods", loading: true, cursor: 1, collapsed: map[string]bool{}}
}
func main() {
	context := flag.String("context", "", "Kubernetes context (defaults to current)")
	namespace := flag.String("namespace", "default", "Kubernetes namespace")
	demo := flag.Bool("demo", false, "use sample data without accessing Kubernetes")
	keyboard := flag.Bool("no-mouse", false, "disable mouse reporting")
	flag.BoolVar(keyboard, "keyboard", false, "keyboard only (alias for --no-mouse)")
	interval := flag.Duration("refresh", 30*time.Second, "auto-refresh interval (0 disables)")
	allNS := flag.Bool("all-namespaces", false, "list across namespaces")
	restore := flag.Bool("restore-forwards", false, "start saved local forwards for this context with --allow-writes")
	writes := flag.Bool("allow-writes", false, "enable workload changes, resource writes, shell and forwarding")
	flag.Parse()
	if len(validation.IsDNS1123Label(*namespace)) != 0 {
		fmt.Fprintln(os.Stderr, "Specify a namespace")
		os.Exit(2)
	}
	m := newModel(*namespace)
	m.keyboard = *keyboard
	m.allowWrites = *writes
	m.restoreForwards = *restore && *writes && !*demo
	if *allNS {
		m.lastNS = m.namespace
		m.namespace = "*"
	}
	if *interval != 0 && *interval < time.Second {
		fmt.Fprintln(os.Stderr, "Use a refresh interval of at least 1s or 0 to disable it")
		os.Exit(2)
	}
	m.interval = *interval
	if !*demo {
		c, err := k8s.NewCLIClient(*context)
		if err != nil {
			fmt.Fprintln(os.Stderr, printable(err.Error()))
			os.Exit(1)
		}
		m.client, m.cluster = c, c.GetCurrentContext()
		m.api, err = newAPI(c)
		if err != nil {
			fmt.Fprintln(os.Stderr, printable(err.Error()))
			os.Exit(1)
		}
		if dir, err := os.UserConfigDir(); err == nil {
			m.path = filepath.Join(dir, "kubikles", "tui-favourites")
			m.readViews()
			data, _ := os.ReadFile(m.path)
			for _, name := range strings.Fields(string(data)) {
				if (resolve(name) == name || strings.HasPrefix(name, "cr:")) && !slices.Contains(m.favourites, name) {
					m.favourites = append(m.favourites, name)
				}
			}
			m.focus(m.kind)
			m.readScopes()
			m.readForwards()
		}
		explicit := *allNS
		flag.Visit(func(f *flag.Flag) {
			if f.Name == "namespace" {
				explicit = true
			}
		})
		if !explicit {
			m.restoreScope()
		}
	}
	opts := []tea.ProgramOption{tea.WithAltScreen()}
	if !*keyboard {
		opts = append(opts, tea.WithMouseCellMotion())
	}
	if err := runTUI(m, opts); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

package main

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"k8s.io/apimachinery/pkg/util/validation"
)

type pickerResult struct {
	id      int
	options []option
	err     error
}

func (m *model) picker(kind string) tea.Cmd {
	d := dialog{kind: kind, title: "Choose " + strings.ToLower(kind), list: true, accept: "Open", fields: []control{entry("Search", "")}, hint: "Type to filter   Up/down select   Enter open"}
	if kind == "Resource" {
		for _, g := range groups {
			for _, key := range g.items {
				d.items = append(d.items, option{key + "  /  " + g.title, key})
			}
		}
		for _, g := range m.sections {
			for _, key := range g.items {
				d.items = append(d.items, option{m.title(key) + "  /  " + g.title, key})
			}
		}
		m.push(d)
		return nil
	}
	d.loading = true
	m.push(d)
	id := m.sequence
	snapshot := *m
	snapshot.kind = kind + "s"
	return func() tea.Msg {
		rows, err := snapshot.list()
		result := pickerResult{id: id, err: err}
		if kind == "Namespace" {
			result.options = append(result.options, option{"All namespaces", "*"})
		}
		for _, r := range rows {
			result.options = append(result.options, option{r.name, r.name})
		}
		return result
	}
}
func (m *model) actions(x, y int) {
	d := dialog{kind: "actions", title: "Actions", list: true, accept: "Open", hint: "Up/down choose   Enter open   Esc back", anchorX: x, anchorY: y}
	add := func(label, key string) { d.items = append(d.items, option{label, key}) }
	if m.blocks() {
		b := m.graph.nodes[m.graph.canvas.boxes[m.graph.cursor].id]
		d.title = b.node.Kind + " / " + b.node.Name
		if b.node.IsSummary {
			add("Load more                    Enter", "blockEnter")
		} else if b.link >= 0 || b.parent < 0 {
			add("Go to resource                   g", "goResource")
			add("Inspect                      Enter", "blockEnter")
		}
		if bID := m.graph.canvas.boxes[m.graph.cursor].id; bID+1 < len(m.graph.nodes) && m.graph.nodes[bID+1].parent == bID {
			add("Fold or expand               Space", "foldBlock")
		}
		add("Compact tree                     t", "graphTree")
		if len(m.links) > 0 {
			add("Follow reference...", "references")
		}
		m.push(d)
		return
	}
	if m.selection.active {
		add("Copy selection              Ctrl+Y", "copySelection")
	} else if len(m.values.fields) > 0 && m.values.selected >= 0 {
		add("Copy value                  Ctrl+Y", "copyValue")
	}
	if m.selectable() {
		add(fmt.Sprintf("Copy all %-23s C", m.page), "copyAll")
	}
	if len(m.rows) > 0 {
		r := m.rows[m.selected]
		d.title = r.name
		if m.page == "" {
			add("Open                         Enter", "enter")
		}
		if len(r.containers) > 0 {
			add("Logs                             l", "l")
			add("Log options...                   L", "logOptions")
			add("Containers", "Containers")
			add("Environment", "Environment")
			add("Volumes", "Volumes")
			add("Events", "Events")
			if m.page == "" {
				add("Metrics dashboard                M", "metrics")
				add("Prometheus history (1h)          H", "Prometheus history")
			}
		}
		if m.kind == "Releases" {
			add("Release history", "History")
			add("Compare revisions (sensitive)...", "Compare revisions")
			if m.page == "" && m.allowWrites && m.client != nil && !m.writing {
				add("Rollback release...", "Rollback")
				add("Upgrade release...", "Upgrade")
			}
			add("Release values (sensitive)", "Values")
			add("Release manifest (sensitive)", "Manifest")
		}
		if m.kind != "Contexts" {
			add("YAML                             y", "y")
		}
		if m.page == "" && len(m.all) > 1 && m.kind != "Secrets" && m.kind != "Contexts" {
			add("Compare...                       D", "compare")
		}
		if m.supportsGraph() {
			add("Dependencies                     d", "d")
			add("Event timeline                   E", "Timeline")
		}
		if m.page != "" {
			add("Find in viewer...                /", "find")
			if len(m.links) > 0 {
				add("Follow reference...", "references")
			}
		}
		if m.page == "" && (m.client == nil || m.allowWrites) {
			switch m.kind {
			case "Pods":
				add("Shell...", "shell")
				add("Port forward...", "forward")
			case "Ingresses":
				add("Forward backend...", "forward")
				add("Forward ingress controller...", "controller")
			case "Services":
				add("Port forward...", "forward")
			case "Deployments", "StatefulSets":
				add("Scale...", "scale")
				add("Restart rollout...", "restart")
			case "ReplicaSets":
				add("Scale...", "scale")
			case "DaemonSets":
				add("Restart rollout...", "restart")
			}
		}
	}
	if m.page == "" {
		if m.canMutate() {
			add("Create YAML...", "create")
			if len(m.rows) > 0 {
				add("Edit YAML...", "edit")
				add("Delete selected...", "delete")
			}
		}
		add("Filter...                        /", "filter")
		add("Jump to resource...              :", "Resource")
		add("Switch context...                C", "Context")
		add("Switch namespace...              N", "Namespace")
		if slices.Contains(m.favourites, m.kind) {
			add("Remove from favourites           f", "star")
		} else {
			add("Add to favourites                f", "star")
		}
		add("Refresh                          r", "refresh")
		if len(m.rows) > 0 {
			add("Table columns...                 b", "columns")
		}
		add("Find resource...                 G", "global")
		add("New working tab", "new")
		add("Switch tab...                    T", "tabs")
		add("Close working tab", "close")
		add("Cluster capacity                 U", "Cluster capacity")
		add("Scan for issues", "Issues")
		add("Namespace permissions", "Permissions")
		add("Check my access...               A", "access")
		add("Save current view...", "save")
		add("Open saved view...               v", "views")
	}
	if len(m.tunnels) > 0 || len(m.forwards) > 0 {
		add("Manage port forwards...          P", "tunnels")
	}
	add("Preferences...                   ,", "settings")
	add("Colour theme...                  Y", "theme")
	add("Keyboard shortcuts               ?", "help")
	m.push(d)
}
func (m *model) supportsGraph() bool {
	switch m.kind {
	case "Pods", "Deployments", "StatefulSets", "DaemonSets", "ReplicaSets", "Jobs", "CronJobs", "PVCs", "PVs", "ConfigMaps", "Secrets", "Services", "Ingresses", "Endpoints", "PriorityClasses", "NetworkPolicies", "IngressClasses", "StorageClasses", "ServiceAccounts", "HPAs", "PDBs":
		return true
	}
	return false
}
func (m *model) openDialog(kind string) tea.Cmd {
	switch kind {
	case "Resource", "Namespace", "Context":
		return m.picker(kind)
	case "filter":
		m.push(dialog{kind: kind, title: "Filter " + m.title(m.kind), fields: []control{entry("Contains", m.filter)}, hint: "Name, namespace or status    Ctrl+U clear"})
	case "compare":
		m.compareDialog()
	case "columns":
		if len(m.rows) == 0 {
			return nil
		}
		d := dialog{kind: kind, title: "Columns / " + m.title(m.kind), list: true, accept: "Apply", hint: "Space toggles   Enter applies   Esc cancels"}
		for _, f := range m.rows[0].fields {
			mark := "[x] "
			if m.hidden[m.kind][f.title] {
				mark = "[ ] "
			}
			d.items = append(d.items, option{mark + f.title, f.title})
		}
		m.push(d)
	case "references":
		d := dialog{kind: kind, title: "Follow reference", list: true, accept: "Open", fields: []control{entry("Search", "")}}
		for i, l := range m.links {
			d.items = append(d.items, option{l.kind + " / " + l.ns + " / " + l.name, strconv.Itoa(i)})
		}
		m.push(d)
	case "namespace":
		m.push(dialog{kind: kind, title: "Set namespace", fields: []control{entry("Namespace", "")}, hint: "Type a name or * for all namespaces"})
	case "settings":
		m.push(dialog{kind: kind, title: "Preferences  /  this session", fields: []control{
			entry("Refresh (s)", strconv.Itoa(int(m.interval/time.Second))),
			entry("Sidebar", strconv.Itoa(m.side)),
			toggle("Auto refresh", !m.paused),
			toggle("Mouse", !m.keyboard),
		}, hint: "0 disables polling   Enter opens a dropdown"})
	case "find":
		m.push(dialog{kind: kind, title: "Find in " + m.page, fields: []control{entry("Contains", m.search)}, accept: "Find", hint: "Enter find   n next   N previous"})
	case "help":
		m.push(dialog{kind: kind, title: "Keyboard shortcuts", lines: strings.Split(help, "\n"), hint: "Arrows scroll   PgUp/PgDn   Esc close"})
	case "logOptions":
		if len(m.rows) == 0 {
			return nil
		}
		r := m.rows[m.selected]
		if len(r.containers) == 0 {
			return nil
		}
		c := control{label: "Container", text: r.containers[clamp(m.container, len(r.containers))]}
		for _, name := range r.containers {
			c.choices = append(c.choices, option{name, name})
		}
		m.push(dialog{kind: kind, title: "Log options  /  " + r.name, fields: []control{c, toggle("Timestamps", !m.noTime), toggle("Previous", m.previous), toggle("Auto reload", m.reloadLogs)}, hint: "Enter opens a dropdown   Tab moves to Apply"})
	case "scale", "restart":
		m.workloadDialog(kind)
	case "views", "save":
		m.viewDialog(kind)
	}
	return nil
}

func (m *model) submit() tea.Cmd {
	d := m.topDialog()
	if d.loading {
		return nil
	}
	value := ""
	if len(d.fields) > 0 {
		value = d.fields[0].text
	}
	if d.list {
		matches := d.matches()
		if d.kind == "Resource" && d.focus == 0 && d.index == 0 && m.resolve(value) != "" {
			value = m.resolve(value)
		} else if d.index < len(matches) {
			value = matches[d.index].value
		} else {
			d.problem = "No match. Change the search or press Esc."
			return nil
		}
	}
	switch d.kind {
	case "release", "releaseConfirm":
		return m.submitRelease()
	case "access":
		return m.checkAccess()
	case "tabs":
		m.dialogs = nil
		return m.tabCommand(value)
	case "global":
		parts := strings.SplitN(value, "/", 3)
		if len(parts) != 3 {
			return nil
		}
		m.dialogs = nil
		if len(m.rows) > 0 {
			m.history = append(m.history, location{m.kind, m.namespace, m.rows[m.selected].id()})
		}
		return m.navigate(location{parts[0], parts[1], parts[2]})
	case "quit":
		return m.exit()
	case "editRetry":
		return m.launchEditor(d.draft.op, d.draft.original, d.draft.updated)
	case "mutation":
		return m.submitMutation()
	case "logFilter":
		return m.submitLogFilter(d)
	case "compare":
		return m.compareSnapshots(value, d.fields[1].text == "On")
	case "references":
		m.link, _ = strconv.Atoi(value)
		m.dialogs = nil
		return m.follow()
	case "columns":
		if m.hidden == nil {
			m.hidden = map[string]map[string]bool{}
		}
		hidden := map[string]bool{}
		for _, o := range d.items {
			hidden[o.value] = strings.HasPrefix(o.label, "[ ]")
		}
		m.hidden[m.kind] = hidden
		if hidden[m.sortCol] {
			m.sortCol = ""
			m.applyFilter()
		}
	case "choice":
		m.pop()
		parent := m.topDialog()
		parent.fields[parent.focus].text = value
		parent.problem = ""
		return nil
	case "theme":
		m.theme = value
		m.dialogs = nil
		return nil
	case "forgetForward":
		return m.toggleForward(d.forwardKey)
	case "shell", "forward", "controller", "tunnels":
		return m.submitTerminal(value)
	case "actions":
		switch value {
		case "copyAll", "copySelection":
			m.dialogs = nil
			return m.copyDocument(value == "copyAll")
		case "copyValue":
			m.dialogs = nil
			return m.copyValue()
		case "goResource", "blockEnter", "foldBlock", "graphTree":
			m.dialogs = nil
			if value == "graphTree" {
				m.graph.tree = true
				m.offset = 0
				m.wrapped = m.content()
				return nil
			}
			return m.moveBlock(map[string]string{"goResource": "g", "blockEnter": "enter", "foldBlock": " "}[value])
		case "theme":
			m.themeDialog()
			return nil
		case "Compare revisions", "Rollback", "Upgrade":
			m.releaseDialog(value)
			return nil
		case "access":
			m.accessDialog()
			return nil
		case "edit", "create", "delete":
			return m.beginMutation(value)
		case "shell", "forward", "controller", "tunnels":
			m.terminalDialog(value)
			return nil
		case "compare", "columns", "references", "filter", "Resource", "Namespace", "Context", "settings", "logOptions", "find", "help", "save", "views", "scale", "restart":
			return m.openDialog(value)
		}
		m.dialogs = nil
		switch value {
		case "Timeline", "Cluster capacity", "Prometheus history", "Issues", "Permissions", "History", "Values", "Manifest":
			return m.toolPage(value)
		case "new", "tabs", "close":
			return m.tabCommand(value)
		case "global":
			return m.globalSearch()
		case "metrics":
			m.openMetrics()
		case "star":
			m.star(m.kind)
		case "refresh":
			return m.refresh()
		case "Containers", "Environment", "Volumes", "Events":
			return m.show(value)
		default:
			return m.inspect(value)
		}
		return nil
	case "Resource":
		m.dialogs = nil
		return m.open(value)
	case "Context":
		m.dialogs = nil
		return m.switchContext(value)
	case "Namespace", "namespace":
		if value != "*" && len(validation.IsDNS1123Label(value)) != 0 {
			d.problem = "Invalid namespace. Use a DNS label or *."
			return nil
		}
		if value == "*" && m.namespace != "*" {
			m.lastNS = m.namespace
		}
		m.namespace = value
		m.filter = ""
		m.dialogs = nil
		return m.open(m.kind)
	case "filter":
		m.filter = value
		m.sidebar = false
		m.applyFilter()
	case "find":
		if value == "" {
			m.search = ""
		} else if !m.find(value, 1, true) {
			d.problem = "No matches in this viewer"
			return nil
		}
	case "settings":
		seconds, err := strconv.Atoi(value)
		if err != nil || seconds < 0 || seconds > 86400 {
			d.problem = "Refresh must be 0 to 86400 seconds"
			d.focus = 0
			return nil
		}
		side, err := strconv.Atoi(d.fields[1].text)
		if err != nil || side < 12 || side > 100 {
			d.problem = "Sidebar width must be 12 to 100"
			d.focus = 1
			return nil
		}
		m.side = side
		m.paused = d.fields[2].text == "Off"
		m.interval = time.Duration(seconds) * time.Second
		m.tickID++
		mouse := d.fields[3].text == "On"
		changed := mouse == m.keyboard
		m.keyboard = !mouse
		m.dialogs = nil
		if changed {
			cmd := tea.DisableMouse
			if mouse {
				cmd = tea.EnableMouseCellMotion
			}
			return tea.Batch(cmd, m.timer())
		}
		return m.timer()
	case "logOptions":
		r := m.rows[m.selected]
		index := slices.Index(r.containers, value)
		if index < 0 {
			d.problem = "Container is no longer available"
			return nil
		}
		m.noTime = d.fields[1].text == "Off"
		m.previous = d.fields[2].text == "On"
		m.reloadLogs = d.fields[3].text == "On"
		m.dialogs = nil
		m.container = index
		m.tab = slices.Index(m.tabs(), "Logs")
		m.links = nil
		m.search = ""
		return m.loadLogs()
	case "scale", "restart", "confirm":
		return m.submitWorkload()
	case "save", "views":
		return m.submitView(value)
	case "removeView":
		return m.submitView(d.lines[0])
	}
	m.dialogs = nil
	return nil
}

func (m *model) find(text string, step int, first bool) bool {
	needle := strings.ToLower(text)
	start := m.match + step
	if first {
		start = 0
	}
	n := len(m.wrapped)
	for i := 0; i < n; i++ {
		j := (start + step*i + n) % n
		if strings.Contains(strings.ToLower(m.wrapped[j]), needle) {
			m.search = text
			m.match = j
			m.offset = j
			m.notice = fmt.Sprintf("Find %s   line %d   n next   N previous", text, j+1)
			return true
		}
	}
	return false
}

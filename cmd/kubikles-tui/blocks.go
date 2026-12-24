package main

import (
	tea "github.com/charmbracelet/bubbletea"
	"kubikles/pkg/k8s"
)

type block struct {
	node                k8s.DependencyNode
	parent, depth, link int
}
type diagram struct {
	canvas      graphLayout
	reveal      bool
	source      *k8s.DependencyGraph
	offsets     map[string]int
	nodes       []block
	folded      map[int]bool
	cursor, pan int
	tree        bool
}

func (g diagram) visible() []int {
	var ids []int
	skip := len(g.nodes) + 1
	for i, n := range g.nodes {
		if n.depth > skip {
			continue
		}
		skip = len(g.nodes) + 1
		ids = append(ids, i)
		if g.folded[i] {
			skip = n.depth
		}
	}
	return ids
}
func (m model) blocks() bool {
	return m.page == "Dependencies" && len(m.graph.nodes) > 0 && !m.graph.tree
}

func (m *model) moveBlock(key string) tea.Cmd {
	g := &m.graph
	ids := g.visible()
	id := ids[g.cursor]
	b := g.nodes[id]
	switch key {
	case "k":
		g.cursor--
	case "j":
		g.cursor++
	case "home":
		g.cursor = 0
	case "end":
		g.cursor = len(ids) - 1
	case "pgup":
		g.cursor -= max(1, m.capacity()/7)
	case "pgdown":
		g.cursor += max(1, m.capacity()/7)
	case "left", "right":
		step := 1
		if key == "left" {
			step = -1
		}
		for i := g.cursor + step; i >= 0 && i < len(ids); i += step {
			if g.nodes[ids[i]].depth == b.depth {
				g.cursor = i
				break
			}
		}
		if ids[g.cursor] == id {
			if key == "left" && id == 0 {
				return m.nextTab("left")
			}
			if key == "right" && id == 0 {
				return m.moveBlock("down")
			}
		}
	case "up":
		for i, v := range ids {
			if v == b.parent {
				g.cursor = i
				break
			}
		}
	case "down":
		if g.folded[id] {
			delete(g.folded, id)
		} else if g.cursor+1 < len(ids) && g.nodes[ids[g.cursor+1]].parent == id {
			g.cursor++
		}
	case " ":
		g.folded[id] = !g.folded[id]
	case "h":
		g.pan = max(0, g.pan-6)
		return nil
	case "l":
		g.pan = min(g.canvas.limit, g.pan+6)
		return nil
	case "g", "enter":
		if id == 0 {
			if key == "g" {
				m.page = ""
				m.body = ""
				m.links = nil
				// The list is the destination. Do not reopen Details on refresh.
				m.returnGraph = nil
				return nil
			}
			return m.show("Details")
		}
		if b.node.IsSummary {
			return m.expandBlock(b.node)
		}
		if b.link < 0 {
			m.notice = "Select a linked resource to inspect"
			return nil
		}
		m.link = b.link
		if key == "g" {
			return m.follow()
		}
		saved := *m
		saved.returnGraph = nil
		cmd := m.follow()
		m.notice = ""
		m.returnGraph = &saved
		return cmd
	}
	g.cursor = clamp(g.cursor, len(ids))
	b = g.nodes[ids[g.cursor]]
	g.reveal = true
	if b.link >= 0 {
		m.link = b.link
	}
	return nil
}

type expansion struct {
	request int
	id      string
	page    *k8s.DependencyGraph
	err     error
}

func (m *model) expandBlock(n k8s.DependencyNode) tea.Cmd {
	if m.client == nil {
		return nil
	}
	m.request++
	m.notice = "Loading more " + n.Kind + "s..."
	id, c, cluster, kind, r := m.request, m.client, m.cluster, m.dependencyKind(), m.rows[m.selected]
	offset := k8s.DefaultNodeLimit + m.graph.offsets[n.ID]
	return func() tea.Msg {
		page, err := c.ExpandDependencyNode(cluster, kind, r.ns, r.name, n.ID, offset)
		return expansion{id, n.ID, page, err}
	}
}

func (m *model) applyExpansion(e expansion) {
	g := &m.graph
	if e.request != m.request || m.page != "Dependencies" || g.source == nil {
		return
	}
	if e.err != nil {
		m.notice = e.err.Error()
		return
	}
	m.notice = ""
	merged := &k8s.DependencyGraph{}
	folded := map[string]bool{}
	for i, n := range g.nodes {
		if g.folded[i] {
			folded[n.node.ID] = true
		}
	}
	for _, n := range g.source.Nodes {
		if n.ID != e.id {
			merged.Nodes = append(merged.Nodes, n)
		}
	}
	merged.Nodes = append(merged.Nodes, e.page.Nodes...)
	// The resolver returns the replacement summary without its parent edge.
	var summary *k8s.DependencyEdge
	for _, edge := range g.source.Edges {
		if edge.Target == e.id || edge.Source == e.id {
			summary = &edge
			continue
		}
		merged.Edges = append(merged.Edges, edge)
	}
	merged.Edges = append(merged.Edges, e.page.Edges...)
	if summary != nil {
		for _, n := range e.page.Nodes {
			if n.ID == e.id {
				merged.Edges = append(merged.Edges, *summary)
				break
			}
		}
	}
	var doc document
	doc.tree(merged)
	doc.linkCustom(m.custom)
	g.source, g.nodes, m.links, m.body = merged, doc.nodes, doc.links, doc.body
	g.offsets[e.id] += k8s.ExpansionLimit
	g.folded = map[int]bool{}
	for i, b := range g.nodes {
		if folded[b.node.ID] {
			g.folded[i] = true
		}
	}
	g.cursor = clamp(g.cursor, len(g.visible()))
	m.link = clamp(m.link, len(m.links))
	if m.blocks() {
		m.moveBlock("")
	}
}

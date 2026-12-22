package main

import (
	"fmt"
	"slices"
	"strings"

	"kubikles/pkg/k8s"
)

const blockHeight = 4

type placement struct{ x, y, level, id int }
type route struct {
	from, to, lane int
	relation       string
}
type graphLayout struct {
	boxes                []placement // indexed by visible cursor
	edges                []route
	width, height, limit int
	styled               []string
}

// Place siblings in contiguous leaf slots. A parent sits over its outermost
// children. Breadth-first ranks keep even non-tree links within one gap.
func (g diagram) layout(view int) graphLayout {
	ids := g.visible()
	index := map[string]int{}
	children := make([][]int, len(g.nodes))
	slots := make([]int, len(g.nodes))
	levels := 1
	for i, id := range ids {
		b := g.nodes[id]
		index[b.node.ID] = i
		levels = max(levels, b.depth+1)
		if b.parent >= 0 {
			children[b.parent] = append(children[b.parent], id)
		}
	}
	leaves := 0
	for _, id := range ids {
		if len(children[id]) == 0 {
			slots[id] = leaves
			leaves++
		}
	}
	gap := 4
	w := max(20, min(36, (view+gap)/max(1, leaves)-gap))
	stride := w + gap
	total := leaves*stride - gap
	start := max(0, (view-total)/2)
	l := graphLayout{width: w, limit: max(0, total-view), boxes: make([]placement, len(ids))}
	for i := len(ids) - 1; i >= 0; i-- {
		id := ids[i]
		x := start + slots[id]*stride
		if c := children[id]; len(c) > 0 {
			first, last := index[g.nodes[c[0]].node.ID], index[g.nodes[c[len(c)-1]].node.ID]
			x = (l.boxes[first].x + l.boxes[last].x) / 2
		}
		l.boxes[i] = placement{x, 0, g.nodes[id].depth, id}
	}
	// Give unrelated overlapping runs separate rows. A fan-out shares a trunk.
	type span struct{ lo, hi, owner int }
	lanes := make([][][]span, levels)
	// Route same-row links closest to the blocks, inside the vertical trunks.
	edges := slices.Clone(g.source.Edges)
	slices.SortStableFunc(edges, func(a, b k8s.DependencyEdge) int {
		distance := func(from, to string) int {
			if l.boxes[index[from]].level == l.boxes[index[to]].level {
				return 0
			}
			return 1
		}
		return distance(a.Source, a.Target) - distance(b.Source, b.Target)
	})
	for _, edge := range edges {
		a, ok := index[edge.Source]
		b, found := index[edge.Target]
		if !ok || !found || a == b {
			continue
		}
		p, q := l.boxes[a], l.boxes[b]
		level := min(p.level, q.level)
		owner := a
		if p.level > q.level {
			owner = b
		}
		if p.level == q.level {
			owner = -1
		}
		s := span{min(p.x, q.x), max(p.x, q.x), owner}
		lane := 0
		for ; lane < len(lanes[level]); lane++ {
			free := true
			for _, other := range lanes[level][lane] {
				if (owner < 0 || other.owner != owner) && s.lo <= other.hi && other.lo <= s.hi {
					free = false
					break
				}
			}
			if free {
				break
			}
		}
		if lane == len(lanes[level]) {
			lanes[level] = append(lanes[level], nil)
		}
		lanes[level][lane] = append(lanes[level][lane], s)
		l.edges = append(l.edges, route{a, b, lane, edge.Relation})
	}
	ys := make([]int, levels)
	for level := range levels {
		ys[level] = l.height
		l.height += blockHeight
		if len(lanes[level]) > 0 {
			l.height += 2 + len(lanes[level])
		}
	}
	for i := range l.boxes {
		l.boxes[i].y = ys[l.boxes[i].level]
	}
	return l
}

func (m *model) drawBlocks() {
	g := &m.graph
	view := max(1, m.width-3)
	l := g.layout(view)
	focus := l.boxes[g.cursor]
	g.pan = min(g.pan, l.limit)
	if g.reveal {
		g.pan = max(0, min(l.limit, focus.x+l.width/2-view/2))
		m.offset = max(0, min(m.offset, focus.y), focus.y+blockHeight-m.capacity())
		g.reveal = false
	}
	// Allocate only the viewport width, even for very wide graphs.
	text := make([][]byte, l.height)
	styles := make([][]byte, l.height)
	for i := range text {
		text[i] = []byte(strings.Repeat(" ", view))
		styles[i] = make([]byte, view)
	}
	put := func(x, y int, ch, style byte) {
		x -= g.pan
		if x < 0 || x >= view {
			return
		}
		old := text[y][x]
		if old == '^' || old == 'v' {
			return
		}
		if ch == '-' && old == '|' || ch == '|' && old == '-' {
			ch = '+'
		}
		if old == '+' {
			ch = '+'
		}
		text[y][x] = ch
		styles[y][x] = max(styles[y][x], style)
	}
	type caption struct {
		x, y  int
		name  string
		style byte
	}
	var labels []caption
	for _, e := range l.edges {
		a, b := l.boxes[e.from], l.boxes[e.to]
		ax, bx := a.x+l.width/2, b.x+l.width/2
		if a.level == b.level {
			offset := l.width / 4
			if ax > bx {
				offset = -offset
			}
			ax += offset
			bx -= offset
		} else if a.level > b.level {
			// An incoming arrow must not obscure the outgoing trunk.
			bx -= 3
		}
		y := min(a.y, b.y) + blockHeight + 1 + e.lane
		style := byte(1)
		if e.from == g.cursor || e.to == g.cursor {
			style = 2
		}
		stem := func(p placement, x int) int {
			end := p.y + blockHeight
			if p.y > y {
				end = p.y - 1
			}
			for i := min(end, y); i <= max(end, y); i++ {
				put(x, i, '|', style)
			}
			return end
		}
		tail := stem(a, ax)
		tip := stem(b, bx)
		if ax != bx {
			for x := max(g.pan, min(ax, bx)); x <= min(g.pan+view-1, max(ax, bx)); x++ {
				put(x, y, '-', style)
			}
		}
		arrow := byte('^')
		if b.y > y {
			arrow = 'v'
		}
		put(bx, tip, arrow, style)
		// Name each branch at its outer endpoint, away from the shared trunk.
		x, row := bx, tip
		if a.level > b.level {
			x, row = ax, tail
		}
		labels = append(labels, caption{x - g.pan, row, printable(e.relation), style})
	}
	for _, label := range labels {
		if label.x < 0 || label.x >= view || label.name == "" {
			continue
		}
		row := text[label.y]
		for _, x := range []int{label.x + 2, label.x - 1 - len(label.name)} {
			end := x + len(label.name)
			if x < 0 || end > view || strings.TrimSpace(string(row[x:end])) != "" {
				continue
			}
			copy(row[x:end], label.name)
			for i := x; i < end; i++ {
				styles[label.y][i] = label.style
			}
			break
		}
	}
	for i, p := range l.boxes {
		b := g.nodes[p.id]
		n := b.node
		mark := ""
		if p.id+1 < len(g.nodes) && g.nodes[p.id+1].parent == p.id {
			mark = "- "
			if g.folded[p.id] {
				mark = "+ "
			}
		}
		status := n.Status
		if n.IsSummary {
			status = fmt.Sprintf("%d more", n.RemainingCount)
		}
		header := mark + n.Kind
		if status != "" {
			header += "  " + status
		}
		if i == g.cursor {
			header = "> " + header
		}
		rule := "+" + strings.Repeat("-", l.width-2) + "+"
		box := func(s string) string {
			s = printable(s)
			if len(s) > l.width-4 {
				s = s[:l.width-7] + "..."
			}
			return fmt.Sprintf("| %-*s |", l.width-4, s)
		}
		for r, line := range []string{rule, box(header), box(n.Name), rule} {
			style := byte(3)
			switch n.Kind {
			case "Pod":
				style = 4
			case "Secret", "ConfigMap":
				style = 5
			case "Service", "Ingress":
				style = 6
			}
			if r == 1 && status != "" {
				style = 5
				switch status {
				case "Ready", "Running", "Active", "Succeeded":
					style = 7
				}
			}
			if i == g.cursor {
				style = 8
			}
			for j := range line {
				x := p.x + j - g.pan
				if x >= 0 && x < view {
					text[p.y+r][x] = line[j]
					styles[p.y+r][x] = style
				}
			}
		}
	}
	palette := [...]string{"0", "37", "1;36", "1;34", "36", "33", "35", "32", "1;30;46"}
	m.wrapped = make([]string, l.height)
	for y, row := range text {
		m.wrapped[y] = string(row)
		var line strings.Builder
		line.WriteByte(' ')
		for x := 0; x < view; {
			end := x + 1
			for end < view && styles[y][end] == styles[y][x] {
				end++
			}
			line.WriteString(cell(palette[styles[y][x]], string(row[x:end]), end-x))
			x = end
		}
		l.styled = append(l.styled, line.String())
	}
	g.canvas = l
}

func (g diagram) hit(x, y int) int {
	for i, p := range g.canvas.boxes {
		if x >= p.x && x < p.x+g.canvas.width && y >= p.y && y < p.y+blockHeight {
			return i
		}
	}
	return -1
}

func (g diagram) selectionHint() string {
	p := g.canvas.boxes[g.cursor]
	n := g.nodes[p.id].node
	label := n.Kind + " / " + n.Namespace + " / " + n.Name
	var links []string
	for _, e := range g.canvas.edges {
		other, dir := e.to, " -> "
		if e.to == g.cursor {
			other, dir = e.from, " <- "
		} else if e.from != g.cursor {
			continue
		}
		target := g.nodes[g.canvas.boxes[other].id].node
		links = append(links, dir+e.relation+" "+target.Name)
	}
	return label + strings.Join(links, " ")
}

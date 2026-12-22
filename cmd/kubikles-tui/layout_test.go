package main

import (
	"fmt"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"
	"kubikles/pkg/k8s"
)

func graphFixture(nodes ...string) *k8s.DependencyGraph {
	g := &k8s.DependencyGraph{}
	for _, name := range nodes {
		g.Nodes = append(g.Nodes, k8s.DependencyNode{ID: name, Kind: "Pod", Name: name, Namespace: "default"})
	}
	return g
}

func showFixture(g *k8s.DependencyGraph, width int) *model {
	m := demoModel()
	m.width, m.height = width, 30
	m.page = "Dependencies"
	d := document{request: m.request, page: m.page}
	d.tree(g)
	send(m, d)
	return m
}

func TestGraphRendersSharedTargetsAndCycles(t *testing.T) {
	g := graphFixture("root", "first", "second", "shared")
	g.Edges = []k8s.DependencyEdge{
		{Source: "root", Target: "first", Relation: "owns"},
		{Source: "root", Target: "second", Relation: "owns"},
		{Source: "first", Target: "shared", Relation: "uses"},
		{Source: "second", Target: "shared", Relation: "mounts"},
		{Source: "second", Target: "first", Relation: "references"},
	}
	m := showFixture(g, 100)
	l := m.graph.canvas
	screen := ansi.Strip(m.View())
	t.Log("\n" + screen)
	if len(l.boxes) != 4 || len(l.edges) != 5 {
		t.Fatal("lost a relationship or duplicated a node")
	}
	first, second, shared := l.boxes[1], l.boxes[3], l.boxes[2]
	if first.y != second.y || first.x+l.width >= second.x || shared.y <= first.y {
		t.Fatal("siblings overlap or shared target on wrong level")
	}
	if strings.Count(m.wrapped[first.y-1], "v") != 2 || m.wrapped[shared.y-1][shared.x+l.width/2] != 'v' || m.wrapped[first.y+blockHeight][first.x+l.width/2+l.width/4] != '^' {
		t.Fatal("missing arrowhead", screen)
	}
	if !strings.Contains(m.wrapped[first.y+blockHeight], "references") || !strings.Contains(m.wrapped[first.y-1], "owns") {
		t.Fatal("missing relationship labels", screen)
	}
	if !strings.Contains(m.wrapped[first.y-2], "+---") {
		t.Fatal("siblings disconnected")
	}
	keys(m, "down", "right")
	if m.graph.cursor != 3 || !strings.Contains(m.graph.selectionHint(), "mounts shared") {
		t.Fatal(m.graph.selectionHint())
	}
	keys(m, "left", "down")
	if m.graph.cursor != 2 || !strings.Contains(m.graph.selectionHint(), "uses first") {
		t.Fatal(m.graph.selectionHint())
	}
	keys(m, "t", "t")
	if len(m.graph.canvas.edges) != 5 {
		t.Fatal("compact tree lost cross-links")
	}
}

func TestGraphMouseAfterPanAndResize(t *testing.T) {
	g := graphFixture("root")
	for i := range 8 {
		id := fmt.Sprintf("pod-%d", i)
		g.Nodes = append(g.Nodes, k8s.DependencyNode{ID: id, Name: id, Kind: "Pod"})
		g.Edges = append(g.Edges, k8s.DependencyEdge{Source: "root", Target: id, Relation: "owns"})
	}
	m := showFixture(g, 54)
	keys(m, "end")
	l := m.graph.canvas
	if m.graph.pan == 0 || m.graph.pan != l.limit {
		t.Fatal("last block offscreen")
	}
	p := l.boxes[7]
	click := func(x int) {
		send(m, tea.MouseMsg{Button: tea.MouseButtonLeft, Action: tea.MouseActionPress, X: x + 1 - m.graph.pan, Y: p.y + 3 - m.offset})
	}
	click(p.x + l.width + 1)
	if m.graph.cursor != 8 {
		t.Fatal("gap consumed click")
	}
	click(p.x + 5)
	if m.graph.cursor != 7 {
		t.Fatal("hit wrong block after pan")
	}
	for _, w := range []int{12, 54, 80, 180, 320} {
		send(m, tea.WindowSizeMsg{Width: w, Height: 24})
		if w < 54 {
			continue
		}
		l = m.graph.canvas
		x := l.boxes[m.graph.cursor].x - m.graph.pan
		if x < 0 || x+l.width > w-3 {
			t.Fatalf("selection clipped at %d", w)
		}
		for _, line := range strings.Split(m.View(), "\n") {
			if ansi.StringWidth(line) > w {
				t.Fatalf("overflow at %d: %q", w, line)
			}
		}
	}
}

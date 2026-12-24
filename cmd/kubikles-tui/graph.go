package main

import (
	"fmt"
	"strings"

	"kubikles/pkg/k8s"
)

func (m model) dependencies(doc *document, r row) {
	if m.client == nil {
		doc.tree(&k8s.DependencyGraph{Nodes: []k8s.DependencyNode{
			{ID: "root", Kind: strings.TrimSuffix(m.title(m.kind), "s"), Name: r.name, Status: r.status},
			{ID: "secret", Kind: "Secret", Name: "credentials", Namespace: r.ns},
			{ID: "config", Kind: "ConfigMap", Name: "settings", Namespace: r.ns}},
			Edges: []k8s.DependencyEdge{{Source: "root", Target: "secret", Relation: "uses"}, {Source: "root", Target: "config", Relation: "mounts"}}})
		return
	}
	g, err := m.client.GetResourceDependencies(m.cluster, m.dependencyKind(), r.ns, r.name)
	if err != nil {
		doc.body = err.Error()
		return
	}
	doc.tree(g)
}
func (m model) dependencyKind() string {
	kind := strings.TrimSuffix(strings.ToLower(m.kind), "s")
	special := map[string]string{"Ingresses": "ingress", "Endpoints": "endpoints", "NetworkPolicies": "networkpolicy", "StorageClasses": "storageclass", "IngressClasses": "ingressclass", "PriorityClasses": "priorityclass"}
	if k := special[m.kind]; k != "" {
		kind = k
	}
	return kind
}

func (d *document) tree(g *k8s.DependencyGraph) {
	d.source = g
	if len(g.Nodes) == 0 {
		d.body = "No dependencies"
		return
	}
	nodes := map[string]k8s.DependencyNode{}
	adj := map[string][]k8s.DependencyEdge{}
	for _, n := range g.Nodes {
		nodes[n.ID] = n
	}
	for _, e := range g.Edges {
		adj[e.Source] = append(adj[e.Source], e)
		adj[e.Target] = append(adj[e.Target], e)
	}
	// Rank nodes by shortest distance from the inspected object. Keep the
	// original edges for rendering shared dependencies and cycles.
	root := g.Nodes[0].ID
	parents := map[string]string{root: ""}
	queue := []string{root}
	for len(queue) > 0 {
		id := queue[0]
		queue = queue[1:]
		for _, e := range adj[id] {
			next := e.Target
			if id == next {
				next = e.Source
			}
			if _, exists := nodes[next]; !exists {
				continue
			}
			if _, ok := parents[next]; !ok {
				parents[next] = id
				queue = append(queue, next)
			}
		}
	}
	seen := map[string]bool{}
	var b strings.Builder
	var walk func(string, string, string, int)
	walk = func(id, prefix, edge string, parent int) {
		index := len(d.nodes)
		link := -1
		n, ok := nodes[id]
		if !ok || seen[id] {
			return
		}
		seen[id] = true
		fmt.Fprintf(&b, "%s%s%s/%s  %s\n", prefix, edge, n.Kind, n.Name, n.Status)
		if edge != "" && !n.IsSummary {
			kind := n.Kind + "s"
			switch n.Kind {
			case "HorizontalPodAutoscaler":
				kind = "HPAs"
			case "PodDisruptionBudget":
				kind = "PDBs"
			case "PriorityClass", "StorageClass", "IngressClass":
				kind = n.Kind + "es"
			case "PersistentVolumeClaim":
				kind = "PVCs"
			case "PersistentVolume":
				kind = "PVs"
			case "Ingress":
				kind = "Ingresses"
			case "Endpoints":
				kind = "Endpoints"
			case "NetworkPolicy":
				kind = "NetworkPolicies"
			}
			if _, ok := known[kind]; ok {
				link = d.addLink(kind, n.Namespace, n.Name)
			}
		}
		d.nodes = append(d.nodes, block{n, parent, len(prefix) / 2, link})
		for _, e := range adj[id] {
			next, dir := e.Target, e.Relation+" -> "
			if id == e.Target {
				next, dir = e.Source, "<- "+e.Relation+" "
			}
			if parents[next] != id {
				continue
			}
			walk(next, prefix+"  ", "|-- "+dir, index)
		}
	}
	walk(g.Nodes[0].ID, "", "", -1)
	d.body = b.String()
}

// Graph nodes carry a kind but no API group. Only link an unambiguous CRD.
func (d *document) linkCustom(custom map[string]resource) {
	if len(custom) == 0 {
		return
	}
	kinds := map[string]string{}
	for key, r := range custom {
		if _, ok := kinds[r.title]; ok {
			kinds[r.title] = ""
		} else {
			kinds[r.title] = key
		}
	}
	for i, b := range d.nodes {
		if b.parent < 0 || b.link >= 0 || b.node.IsSummary {
			continue
		}
		if key := kinds[b.node.Kind]; key != "" {
			d.nodes[i].link = d.addLink(key, b.node.Namespace, b.node.Name)
		}
	}
}

package main

import (
	"fmt"
	"strings"

	v1 "k8s.io/api/core/v1"
)

const (
	good    = "1;32"
	caution = "1;33"
	bad     = "1;31"
)

type fact struct {
	label, text, style string
	target             location
}

func info(label, text string) fact     { return fact{label: label, text: text} }
func (f fact) color(style string) fact { f.style = style; return f }
func (f fact) to(kind, ns, name string) fact {
	if kind != "" && name != "" {
		f.target = location{kind, ns, name}
	}
	return f
}
func health(ok bool) string {
	if ok {
		return good
	}
	return bad
}

func (b *inspectorText) paint(value, style string, target location) {
	if value == "" {
		return
	}
	if target.name != "" {
		b.WriteString("> ")
	}
	b.value(value)
	if b.decor == nil {
		b.decor = map[int]decoration{}
	}
	b.decor[len(b.fields)-1] = decoration{style, target}
}
func (b *inspectorText) stat(f fact) {
	fmt.Fprintf(b, "  %-16s ", f.label)
	if f.text == "" {
		b.WriteString("-")
		return
	}
	b.paint(f.text, f.style, f.target)
}
func (b *inspectorText) stats(items ...fact) {
	for _, f := range items {
		b.stat(f)
		b.WriteByte('\n')
	}
}
func (b *inspectorText) panels(left string, a []fact, right string, z []fact) {
	split := min(72, b.width/2)
	fits := func(items []fact, room int) bool {
		for _, f := range items {
			if cells(f.text)+23 > room || strings.Contains(f.text, "\n") {
				return false
			}
		}
		return true
	}
	if b.width < 96 || !fits(a, split) || !fits(z, b.width-split-3) {
		b.line("-- %s", left)
		b.stats(a...)
		b.line("\n-- %s", right)
		b.stats(z...)
		return
	}
	b.line("-- %-*s | -- %s", split-3, left, right)
	for i := 0; i < max(len(a), len(z)); i++ {
		start := b.Len()
		if i < len(a) {
			b.stat(a[i])
		}
		if i < len(z) {
			used := cells(b.String()[start:])
			b.WriteString(strings.Repeat(" ", max(0, split-used)) + " | ")
			b.stat(z[i])
		}
		b.WriteByte('\n')
	}
}

func (b *inspectorText) podOverview(p *v1.Pod, r row) {
	b.line("-- POD   %s / %s\n", r.ns, r.name)
	restarts := info("Restarts", r.value("Restarts"))
	if restarts.text != "0" {
		restarts.style = caution
	}
	status := health(!r.unhealthy)
	if r.status == "Pending" || r.status == "Terminating" {
		status = caution
	}
	b.panels("HEALTH", []fact{
		info("Status", r.status).color(status), info("Ready", r.value("Ready")).color(status), restarts, info("Age", r.value("Age")), info("QoS", string(p.Status.QOSClass)),
	}, "PLACEMENT", []fact{
		info("Namespace", r.ns).to("Namespaces", "", r.ns),
		info("Node", p.Spec.NodeName).to("Nodes", "", p.Spec.NodeName),
		info("Pod IP", p.Status.PodIP), info("Host IP", p.Status.HostIP),
		info("Service account", p.Spec.ServiceAccountName).to("ServiceAccounts", r.ns, p.Spec.ServiceAccountName),
	})
	for _, o := range p.OwnerReferences {
		f := info("Owner", o.Kind+"/"+o.Name)
		if _, ok := known[o.Kind+"s"]; ok {
			f = f.to(o.Kind+"s", r.ns, o.Name)
		}
		b.stats(f)
	}
	if p.Status.Message != "" {
		b.stats(info("Message", p.Status.Message).color(caution))
	}
	b.line("\n-- RESOURCE USAGE")
	for _, name := range []v1.ResourceName{v1.ResourceCPU, v1.ResourceMemory} {
		label, unit := "CPU", "m"
		if name == v1.ResourceMemory {
			label, unit = "Memory", "Mi"
		}
		measured := r.value(label)
		fmt.Fprintf(b, "  %-8s ", label)
		b.value(measured)
		b.WriteString(strings.Repeat(" ", max(1, 10-len(measured))))
		limit, source := podBudget(p, name)
		switch {
		case measured == "-" || measured == "":
			b.WriteString("No sample")
		case limit <= 0:
			b.WriteString("No complete limit or request")
		default:
			used := r.cpuMillis
			if name == v1.ResourceMemory {
				used = r.memoryBytes
			}
			pct := 100 * float64(used) / float64(limit)
			b.meter(pct, min(24, max(6, b.width-47)))
			if name == v1.ResourceMemory {
				limit >>= 20
			}
			fmt.Fprintf(b, " %s %d%s", source, limit, unit)
		}
		b.WriteByte('\n')
	}
	b.line("\n-- CONDITIONS")
	if len(p.Status.Conditions) == 0 {
		b.line("  No reported conditions")
	}
	for _, c := range p.Status.Conditions {
		fmt.Fprintf(b, "  %-29s ", c.Type)
		tone := health(c.Status == v1.ConditionTrue)
		if c.Status == v1.ConditionUnknown {
			tone = caution
		}
		b.paint(string(c.Status), tone, location{})
		b.WriteString(strings.Repeat(" ", max(1, 7-len(c.Status))))
		b.value(c.Reason)
		b.field(" ", c.Message)
	}
	b.line("\n-- LABELS")
	b.writeMap(p.Labels)
	b.line("\n-- ANNOTATIONS")
	b.writeMap(p.Annotations)
}
func (b *inspectorText) meter(percent float64, width int) {
	n := int(max(0, min(100, percent))*float64(width)/100 + 0.5)
	tone := good
	if percent >= 90 {
		tone = bad
	} else if percent >= 70 {
		tone = caution
	}
	b.paint(fmt.Sprintf("[%s%s] %3.0f%%", strings.Repeat("#", n), strings.Repeat(".", width-n), percent), tone, location{})
}

// Use an explicit pod budget first. Never present a partial container
// limit as a pod-wide limit. Regular init containers are not concurrent.
func podBudget(p *v1.Pod, name v1.ResourceName) (int64, string) {
	amount := func(res v1.ResourceRequirements, limits bool) int64 {
		list := res.Requests
		if limits {
			list = res.Limits
		}
		q := list[name]
		if name == v1.ResourceCPU {
			return q.MilliValue()
		}
		return q.Value()
	}
	for _, limits := range []bool{true, false} {
		label := "request"
		if limits {
			label = "limit"
		}
		if res := p.Spec.Resources; res != nil {
			if n := amount(*res, limits); n > 0 {
				return n, label
			}
		}
		var sum int64
		complete := true
		for idx, group := range [][]v1.Container{p.Spec.Containers, p.Spec.InitContainers} {
			for i := range group {
				c := &group[i]
				if idx == 1 && (c.RestartPolicy == nil || *c.RestartPolicy != v1.ContainerRestartPolicyAlways) {
					continue
				}
				n := amount(c.Resources, limits)
				sum += n
				complete = complete && n > 0
			}
		}
		if complete && sum > 0 {
			return sum, label
		}
	}
	return 0, ""
}

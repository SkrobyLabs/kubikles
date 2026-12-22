package main

import (
	"fmt"
	"slices"
	"strings"
	"time"
)

type sample struct {
	when         time.Time
	count, total int
	cpu, mem     int64
}

func (m *model) samplePods() {
	if m.kind != "Pods" {
		return
	}
	if m.metricScope != m.cluster+"/"+m.namespace {
		m.samples = nil
		m.metricScope = m.cluster + "/" + m.namespace
	}
	point := sample{when: time.Now(), total: len(m.all)}
	for _, r := range m.all {
		if r.value("CPU") == "-" {
			continue
		}
		var cpu, mem int64
		if _, err := fmt.Sscanf(r.value("CPU"), "%dm", &cpu); err != nil {
			continue
		}
		if _, err := fmt.Sscanf(r.value("Memory"), "%dMi", &mem); err != nil {
			continue
		}
		point.cpu += cpu
		point.mem += mem
		point.count++
	}
	m.samples = append(m.samples, point)
	if len(m.samples) > 120 {
		m.samples = slices.Clone(m.samples[len(m.samples)-120:])
	}
}
func chart(values []int64, width int) string {
	if len(values) == 0 {
		return ""
	}
	if len(values) > width {
		values = values[len(values)-width:]
	}
	peak := max(int64(1), slices.Max(values))
	var b strings.Builder
	for level := 5; level > 0; level-- {
		fmt.Fprintf(&b, "%8d |", int64(level)*peak/5)
		for _, v := range values {
			if v < 0 {
				b.WriteByte('?')
			} else if v*5 > int64(level-1)*peak {
				b.WriteByte('#')
			} else {
				b.WriteByte(' ')
			}
		}
		b.WriteByte('\n')
	}
	return b.String()
}
func (m model) dashboard() string {
	if len(m.samples) == 0 {
		return "Waiting for a pod snapshot"
	}
	last := m.samples[len(m.samples)-1]
	var cpu, mem []int64
	for _, s := range m.samples {
		if s.count == 0 {
			cpu = append(cpu, -1)
			mem = append(mem, -1)
		} else {
			cpu = append(cpu, s.cpu)
			mem = append(mem, s.mem)
		}
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%s / %s    %d of %d pods reporting    %s\n", m.cluster, m.namespace, last.count, last.total, last.when.Format("15:04:05"))
	if last.count == 0 {
		b.WriteString("No current metrics. Check metrics API access.\n")
	}
	fmt.Fprintf(&b, "\nCPU   %dm\n%s\nMemory   %d MiB\n%s\n", last.cpu, chart(cpu, max(1, m.width-15)), last.mem, chart(mem, max(1, m.width-15)))
	fmt.Fprintf(&b, "%d snapshots since %s    ? missing sample\n\n", len(cpu), m.samples[0].when.Format("15:04:05"))
	rows := slices.Clone(m.all)
	slices.SortStableFunc(rows, func(a, b row) int { return compare(b, a, "CPU") })
	b.WriteString("      CPU      Memory   Pod\n")
	for _, r := range rows {
		fmt.Fprintf(&b, "%9s  %10s   %s\n", r.value("CPU"), r.value("Memory"), r.id())
	}
	return b.String()
}

func (m *model) openMetrics() {
	m.page = "Metrics"
	m.tab = -1
	m.offset = 0
	m.links = nil
	m.body = m.dashboard()
}

package main

import (
	"context"
	"fmt"
	"kubikles/pkg/k8s"
	"math"
	"strings"
	"time"
)

func capacityReport(nodes []k8s.NodeMetrics) string {
	if len(nodes) == 0 {
		return "No node samples available"
	}
	var total k8s.NodeMetrics
	for _, n := range nodes {
		total.CPUUsage += n.CPUUsage
		total.CPUCapacity += n.CPUCapacity
		total.CPURequested += n.CPURequested
		total.MemoryUsage += n.MemoryUsage
		total.MemCapacity += n.MemCapacity
		total.MemRequested += n.MemRequested
		total.PodCount += n.PodCount
		total.PodCapacity += n.PodCapacity
	}
	var b strings.Builder
	write := func(n k8s.NodeMetrics) {
		fmt.Fprintf(&b, "-- %s   Pods %d/%d\n", n.Name, n.PodCount, n.PodCapacity)
		fmt.Fprintf(&b, "%-10s %8s %9s %9s %8s\n", "Resource", "Used", "Requested", "Alloc.", "Use")
		line := func(unit string, used, requested, alloc, scale int64) {
			pct := "-"
			if alloc > 0 {
				pct = fmt.Sprintf("%.1f%%", 100*float64(used)/float64(alloc))
			}
			fmt.Fprintf(&b, "%-10s %8d %9d %9d %8s\n", unit, used/scale, requested/scale, alloc/scale, pct)
		}
		line("CPU m", n.CPUUsage, n.CPURequested, n.CPUCapacity, 1)
		line("RAM MiB", n.MemoryUsage, n.MemRequested, n.MemCapacity, 1<<20)
		b.WriteByte('\n')
	}
	total.Name = fmt.Sprintf("CLUSTER / %d reporting nodes", len(nodes))
	write(total)
	for _, n := range nodes {
		write(n)
	}
	return b.String()
}

func (m model) clusterCapacity() string {
	if m.client == nil {
		return capacityReport([]k8s.NodeMetrics{{Name: "demo-node", CPUCapacity: 4000, CPUUsage: 1200, CPURequested: 2100, MemCapacity: 8 << 30, MemRequested: 4 << 30, MemoryUsage: 3 << 30, PodCount: 40, PodCapacity: 110}})
	}
	data, err := m.client.GetNodeMetrics()
	if err != nil {
		return err.Error()
	}
	if !data.Available {
		return "Node metrics unavailable. " + data.Error
	}
	return capacityReport(data.Metrics)
}

func historyChart(points []k8s.MetricsDataPoint, start, end time.Time, width int, scale float64) string {
	if len(points) == 0 {
		return "No samples\n"
	}
	values := make([]int64, width)
	for i := range values {
		values[i] = -1
	}
	for _, p := range points {
		if p.Timestamp < start.UnixMilli() || p.Timestamp > end.UnixMilli() || math.IsNaN(p.Value) || math.IsInf(p.Value, 0) {
			continue
		}
		i := min(width-1, int((p.Timestamp-start.UnixMilli())*int64(width)/end.Sub(start).Milliseconds()))
		values[i] = max(values[i], int64(math.Round(p.Value/scale)))
	}
	return chart(values, width)
}

func (m model) podHistory(ctx context.Context) string {
	if m.client == nil {
		return "Prometheus history requires a live context."
	}
	r := m.rows[m.selected]
	info, err := m.client.DetectPrometheus(m.cluster)
	if err != nil {
		return err.Error()
	}
	if info == nil || !info.Available {
		return "No accessible Prometheus service detected"
	}
	end := time.Now().UTC().Truncate(time.Second)
	start := end.Add(-time.Hour)
	width := max(10, min(180, m.width-15))
	data, err := m.client.GetPodMetricsHistoryWithContext(ctx, m.cluster, info, r.ns, r.name, "", start, end, width*2)
	if err != nil {
		return err.Error()
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%s/%s   %s - %s UTC\nPeak per interval   ? missing\n", r.ns, r.name, start.Format("15:04"), end.Format("15:04"))
	if len(data.Containers) == 0 {
		return b.String() + "No samples"
	}
	for _, c := range data.Containers {
		fmt.Fprintf(&b, "\n-- %s\nCPU m\n%sMemory MiB\n%s", c.Container, historyChart(c.CPU, start, end, width, 1), historyChart(c.Memory, start, end, width, 1<<20))
	}
	return b.String()
}

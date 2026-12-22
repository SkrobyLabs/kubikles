package main

import (
	"fmt"
	v1 "k8s.io/api/core/v1"
	"slices"
	"strings"
)

func alignedMap(values map[string]string) string {
	keys := make([]string, 0, len(values))
	width := 16
	for k := range values {
		keys = append(keys, k)
		width = min(38, max(width, len(k)))
	}
	slices.Sort(keys)
	var b strings.Builder
	for _, k := range keys {
		if len(k) > width {
			fmt.Fprintf(&b, "  %s\n  %-*s  %s\n", k, width, "", values[k])
		} else {
			fmt.Fprintf(&b, "  %-*s  %s\n", width, k, values[k])
		}
	}
	if len(keys) == 0 {
		return "  None"
	}
	return strings.TrimSuffix(b.String(), "\n")
}

func containerTable(c v1.Container, r row) string {
	var b strings.Builder
	line := func(format string, a ...any) { fmt.Fprintf(&b, format+"\n", a...) }
	line("  %-15s  %s", "Image", c.Image)
	line("\n-- RESOURCES")
	line("  %-10s %10s %10s %10s", "Resource", "Usage", "Request", "Limit")
	for _, name := range []v1.ResourceName{v1.ResourceCPU, v1.ResourceMemory} {
		current, request, limit := "-", "-", "-"
		if u, ok := r.usage[c.Name]; ok {
			current = fmt.Sprintf("%dm", u.cpu)
			if name == v1.ResourceMemory {
				current = fmt.Sprintf("%dMi", u.mem>>20)
			}
		}
		if q, ok := c.Resources.Requests[name]; ok {
			request = q.String()
		}
		if q, ok := c.Resources.Limits[name]; ok {
			limit = q.String()
		}
		line("  %-10s %10s %10s %10s", name, current, request, limit)
	}
	if c.LivenessProbe != nil || c.ReadinessProbe != nil || c.StartupProbe != nil {
		line("\n-- HEALTH PROBES")
		line("  %-10s %7s %7s %8s %8s", "Probe", "Delay", "Period", "Timeout", "Failures")
		for _, test := range []struct {
			name string
			p    *v1.Probe
		}{{"Startup", c.StartupProbe}, {"Liveness", c.LivenessProbe}, {"Readiness", c.ReadinessProbe}} {
			p := test.p
			if p == nil {
				continue
			}
			line("  %-10s %6ds %6ds %7ds %8d", test.name, p.InitialDelaySeconds, p.PeriodSeconds, p.TimeoutSeconds, p.FailureThreshold)
			switch {
			case p.HTTPGet != nil:
				line("    %s :%s%s", p.HTTPGet.Scheme, p.HTTPGet.Port.String(), p.HTTPGet.Path)
			case p.TCPSocket != nil:
				line("    TCP :%s", p.TCPSocket.Port.String())
			case p.GRPC != nil:
				line("    gRPC :%d", p.GRPC.Port)
			case p.Exec != nil:
				line("    Exec %s", strings.Join(p.Exec.Command, " "))
			}
		}
	}
	if len(c.Ports) > 0 {
		line("\n-- PORTS")
	}
	for _, port := range c.Ports {
		line("  %-25s %d/%s", port.Name, port.ContainerPort, port.Protocol)
	}
	if len(c.VolumeMounts) > 0 {
		line("\n-- VOLUME MOUNTS")
	}
	for _, mount := range c.VolumeMounts {
		line("  %-25s %s", mount.Name, mount.MountPath)
	}
	return strings.TrimSuffix(b.String(), "\n")
}

package main

import (
	"fmt"
	"slices"
	"strings"

	v1 "k8s.io/api/core/v1"
)

func alignedMap(values map[string]string) string {
	var b inspectorText
	b.writeMap(values)
	return strings.TrimSuffix(b.String(), "\n")
}
func (b *inspectorText) writeMap(values map[string]string) {
	keys := make([]string, 0, len(values))
	width := 16
	for k := range values {
		keys = append(keys, k)
		width = min(38, max(width, len(k)))
	}
	slices.Sort(keys)

	for _, k := range keys {
		if len(k) > width {
			b.field(fmt.Sprintf("  %s\n  %-*s  ", k, width, ""), values[k])
		} else {
			b.field(fmt.Sprintf("  %-*s  ", width, k), values[k])
		}
	}
	if len(keys) == 0 {
		b.line("  None")
	}
}

func (b *inspectorText) containerTable(c v1.Container, r row) {
	line := b.line
	b.field(fmt.Sprintf("  %-15s  ", "Image"), c.Image)
	for _, arg := range c.Command {
		b.stats(info("Command", arg))
	}
	for _, arg := range c.Args {
		b.stats(info("Argument", arg))
	}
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
		fmt.Fprintf(b, "  %-10s", name)
		for _, s := range []string{current, request, limit} {
			if s == "-" {
				fmt.Fprintf(b, "%11s", s)
			} else {
				b.column(s, 11)
			}
		}
		b.WriteByte('\n')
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
			fmt.Fprintf(b, "  %-10s", test.name)
			b.column(fmt.Sprintf("%ds", p.InitialDelaySeconds), 8)
			b.column(fmt.Sprintf("%ds", p.PeriodSeconds), 8)
			b.column(fmt.Sprintf("%ds", p.TimeoutSeconds), 9)
			b.column(fmt.Sprint(p.FailureThreshold), 9)
			b.WriteByte('\n')
			switch {
			case p.HTTPGet != nil:
				b.field(fmt.Sprintf("    %s :", p.HTTPGet.Scheme), p.HTTPGet.Port.String()+p.HTTPGet.Path)
			case p.TCPSocket != nil:
				b.field("    TCP :", p.TCPSocket.Port.String())
			case p.GRPC != nil:
				b.field("    gRPC :", fmt.Sprint(p.GRPC.Port))
			case p.Exec != nil:
				b.field("    Exec ", strings.Join(p.Exec.Command, " "))
			}
		}
	}
	if len(c.Ports) > 0 {
		line("\n-- PORTS")
	}
	for _, port := range c.Ports {
		b.field(fmt.Sprintf("  %-25s ", port.Name), fmt.Sprintf("%d/%s", port.ContainerPort, port.Protocol))
	}
	if len(c.VolumeMounts) > 0 {
		line("\n-- VOLUME MOUNTS")
	}
	for _, mount := range c.VolumeMounts {
		mode := "rw"
		if mount.ReadOnly {
			mode = "ro"
		}
		var target location
		if p, ok := r.object.(*v1.Pod); ok {
			for _, v := range p.Spec.Volumes {
				if v.Name == mount.Name {
					target = volumeFact(v, r.ns).target
					break
				}
			}
		}
		fmt.Fprintf(b, "  %s  ", mode)
		marker := 0
		if target.name != "" {
			marker = 2
		}
		b.paint(mount.Name, "", target)
		b.field(strings.Repeat(" ", max(2, 26-len(mount.Name)-marker)), mount.MountPath)
		if mount.SubPath != "" {
			b.stats(info("Subpath", mount.SubPath))
		}
	}
}

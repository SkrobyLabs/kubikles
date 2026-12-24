package main

import (
	"encoding/json"
	"fmt"
	apps "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	v1 "k8s.io/api/core/v1"
	netv1 "k8s.io/api/networking/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"strings"
)

// Decode only on inspection. The table and YAML retain the original object.
func (b *inspectorText) resourceOverview(kind string, r row) bool {
	obj, ok := r.object.(map[string]any)
	if !ok {
		return false
	}
	decode := func(dst any) bool {
		data, err := json.Marshal(obj)
		return err == nil && json.Unmarshal(data, dst) == nil
	}
	b.line("")
	switch kind {
	case "Deployments":
		var d apps.Deployment
		if !decode(&d) || obj["spec"] == nil {
			return false
		}
		want := int32(1)
		if d.Spec.Replicas != nil {
			want = *d.Spec.Replicas
		}
		s := d.Status
		tone := caution
		if s.AvailableReplicas == want && s.UpdatedReplicas == want && s.ReadyReplicas == want && s.ObservedGeneration >= d.Generation {
			tone = good
		}
		b.panels("REPLICAS", []fact{
			info("Desired", fmt.Sprint(want)), info("Ready", fmt.Sprint(s.ReadyReplicas)).color(tone), info("Available", fmt.Sprint(s.AvailableReplicas)), info("Updated", fmt.Sprint(s.UpdatedReplicas)),
		}, "ROLLOUT", []fact{
			info("Strategy", string(d.Spec.Strategy.Type)), info("Unavailable", fmt.Sprint(s.UnavailableReplicas)), info("Paused", fmt.Sprint(d.Spec.Paused)), info("Observed / gen", fmt.Sprintf("%d / %d", s.ObservedGeneration, d.Generation)),
		})
		b.workloadTemplate(d.Spec.Selector, d.Spec.Template.Spec, r.ns)
		for _, c := range s.Conditions {
			style := caution
			if c.Type == apps.DeploymentReplicaFailure && c.Status == v1.ConditionTrue {
				style = bad
			} else if c.Type != apps.DeploymentReplicaFailure && c.Status == v1.ConditionTrue {
				style = good
			}
			b.stats(info(string(c.Type), string(c.Status)).color(style))
			if c.Reason != "" {
				b.stats(info("Reason", c.Reason))
			}
		}
	case "StatefulSets", "DaemonSets", "ReplicaSets", "Jobs", "CronJobs":
		if obj["spec"] == nil {
			return false
		}
		count := func(label string, n int32) fact { return info(label, fmt.Sprint(n)) }
		desired := func(n *int32) fact {
			if n == nil {
				return count("Desired", 1)
			}
			return count("Desired", *n)
		}
		switch kind {
		case "StatefulSets":
			var d apps.StatefulSet
			if !decode(&d) {
				return false
			}
			s := d.Status
			b.panels("REPLICAS", []fact{desired(d.Spec.Replicas), count("Ready", s.ReadyReplicas), count("Updated", s.UpdatedReplicas)}, "ROLLOUT", []fact{info("Strategy", string(d.Spec.UpdateStrategy.Type)), info("Current revision", s.CurrentRevision), info("Update revision", s.UpdateRevision)})
			if name := d.Spec.ServiceName; name != "" {
				b.stats(info("Service", name).to("Services", r.ns, name))
			}
			b.workloadTemplate(d.Spec.Selector, d.Spec.Template.Spec, r.ns)
		case "DaemonSets":
			var d apps.DaemonSet
			if !decode(&d) {
				return false
			}
			s := d.Status
			b.panels("NODES", []fact{count("Desired", s.DesiredNumberScheduled), count("Ready", s.NumberReady), count("Misscheduled", s.NumberMisscheduled)}, "ROLLOUT", []fact{info("Strategy", string(d.Spec.UpdateStrategy.Type)), count("Updated", s.UpdatedNumberScheduled), count("Unavailable", s.NumberUnavailable)})
			b.workloadTemplate(d.Spec.Selector, d.Spec.Template.Spec, r.ns)
		case "ReplicaSets":
			var d apps.ReplicaSet
			if !decode(&d) {
				return false
			}
			b.line("-- REPLICAS")
			b.stats(desired(d.Spec.Replicas), count("Current", d.Status.Replicas), count("Ready", d.Status.ReadyReplicas), count("Available", d.Status.AvailableReplicas))
			b.workloadTemplate(d.Spec.Selector, d.Spec.Template.Spec, r.ns)
		case "Jobs":
			var d batchv1.Job
			if !decode(&d) {
				return false
			}
			s := d.Status
			b.line("-- EXECUTION")
			b.stats(count("Active", s.Active), count("Succeeded", s.Succeeded), count("Failed", s.Failed))
			if n := d.Spec.Completions; n != nil {
				b.stats(count("Completions", *n))
			}
			for _, c := range s.Conditions {
				if c.Status == v1.ConditionTrue {
					b.stats(info("Condition", string(c.Type)), info("Reason", c.Reason))
				}
			}
			b.workloadTemplate(d.Spec.Selector, d.Spec.Template.Spec, r.ns)
		case "CronJobs":
			var d batchv1.CronJob
			if !decode(&d) {
				return false
			}
			b.line("-- SCHEDULE")
			b.stats(info("Schedule", d.Spec.Schedule), info("Concurrency", string(d.Spec.ConcurrencyPolicy)), info("Suspended", fmt.Sprint(d.Spec.Suspend != nil && *d.Spec.Suspend)))
			if d.Spec.TimeZone != nil {
				b.stats(info("Time zone", *d.Spec.TimeZone))
			}
			for _, job := range d.Status.Active {
				b.stats(info("Active job", job.Name).to("Jobs", r.ns, job.Name))
			}
			spec := d.Spec.JobTemplate.Spec
			b.workloadTemplate(spec.Selector, spec.Template.Spec, r.ns)
		}
	case "Services":
		var svc v1.Service
		if !decode(&svc) || obj["spec"] == nil {
			return false
		}
		s := svc.Spec
		b.line("-- NETWORK")
		b.stats(info("Type", string(s.Type)), info("Cluster IP", s.ClusterIP))
		if s.ExternalName != "" {
			b.stats(info("External name", s.ExternalName))
		}
		for _, ip := range s.ExternalIPs {
			b.stats(info("External IP", ip))
		}
		for _, lb := range svc.Status.LoadBalancer.Ingress {
			b.stats(info("Load balancer", strings.TrimSpace(lb.IP+" "+lb.Hostname)))
		}
		if len(s.Selector) > 0 {
			b.stats(info("Endpoints", r.name).to("Endpoints", r.ns, r.name))
			b.line("\n-- SELECTOR")
			b.writeMap(s.Selector)
		}
		b.line("\n-- PORTS")
		b.line("  %-16s %-12s %-14s %s", "Name", "Service", "Target", "Node")
		for _, p := range s.Ports {
			node := "-"
			if p.NodePort != 0 {
				node = fmt.Sprint(p.NodePort)
			}
			for _, f := range []struct {
				s string
				w int
			}{{p.Name, 17}, {fmt.Sprintf("%d/%s", p.Port, p.Protocol), 13}, {p.TargetPort.String(), 15}, {node, 0}} {
				if f.w == 17 {
					b.WriteString("  ")
				}
				b.value(f.s)
				b.WriteString(strings.Repeat(" ", max(1, f.w-len(f.s))))
			}
			b.WriteByte('\n')
		}
	case "Ingresses":
		var ing netv1.Ingress
		if !decode(&ing) || obj["spec"] == nil {
			return false
		}
		s := ing.Spec
		b.line("-- ROUTES")
		if s.IngressClassName != nil {
			name := *s.IngressClassName
			b.stats(info("Ingress class", name).to("IngressClasses", "", name))
		}
		backend := func(dest netv1.IngressBackend) {
			if svc := dest.Service; svc != nil {
				port := svc.Port.Name
				if port == "" {
					port = fmt.Sprint(svc.Port.Number)
				}
				b.stats(info("Service", svc.Name).to("Services", r.ns, svc.Name), info("Port", port))
			} else if v := dest.Resource; v != nil {
				b.stats(info(v.Kind, v.Name))
			}
		}
		if s.DefaultBackend != nil {
			b.line("  Default backend")
			backend(*s.DefaultBackend)
		}
		for _, rule := range s.Rules {
			host := rule.Host
			if host == "" {
				host = "*"
			}
			if rule.HTTP == nil {
				continue
			}
			for _, p := range rule.HTTP.Paths {
				b.line("")
				b.stats(info("Host", host), info("Path", p.Path))
				if p.PathType != nil {
					b.stats(info("Match", string(*p.PathType)))
				}
				backend(p.Backend)
			}
		}
		for _, tls := range s.TLS {
			b.line("\n-- TLS")
			b.stats(info("Hosts", strings.Join(tls.Hosts, ", ")), info("Secret", tls.SecretName).to("Secrets", r.ns, tls.SecretName))
		}
	case "Nodes":
		var node v1.Node
		if !decode(&node) || obj["status"] == nil {
			return false
		}
		n := node.Status.NodeInfo
		conditions := []fact{info("Cordoned", fmt.Sprint(node.Spec.Unschedulable))}
		for _, c := range node.Status.Conditions {
			tone := caution
			switch c.Type {
			case v1.NodeReady:
				tone = health(c.Status == v1.ConditionTrue)
			case v1.NodeMemoryPressure, v1.NodeDiskPressure, v1.NodePIDPressure, v1.NodeNetworkUnavailable:
				tone = health(c.Status == v1.ConditionFalse)
			}
			if c.Status == v1.ConditionUnknown {
				tone = caution
			}
			conditions = append(conditions, info(string(c.Type), string(c.Status)).color(tone))
		}
		b.panels("HEALTH", conditions, "SYSTEM", []fact{info("Kubelet", n.KubeletVersion), info("Runtime", n.ContainerRuntimeVersion), info("Kernel", n.KernelVersion), info("OS", n.OSImage), info("Architecture", n.Architecture)})
		b.line("\n-- ALLOCATABLE / CAPACITY")
		for _, k := range []v1.ResourceName{v1.ResourceCPU, v1.ResourceMemory, v1.ResourcePods, v1.ResourceEphemeralStorage} {
			a, ok := node.Status.Allocatable[k]
			total, reported := node.Status.Capacity[k]
			if !ok && !reported {
				continue
			}
			x, y := "-", "-"
			if ok {
				x = a.String()
			}
			if reported {
				y = total.String()
			}
			fmt.Fprintf(b, "  %-19s ", k)
			b.value(x)
			b.field(" / ", y)
		}
		for _, a := range node.Status.Addresses {
			b.stats(info(string(a.Type), a.Address))
		}
		for _, t := range node.Spec.Taints {
			b.stats(info("Taint", t.ToString()))
		}
	default:
		return false
	}
	return true
}

func (b *inspectorText) workloadTemplate(selector *meta.LabelSelector, spec v1.PodSpec, ns string) {
	if selector != nil {
		b.stats(info("Selector", meta.FormatLabelSelector(selector)))
	}

	if name := spec.ServiceAccountName; name != "" {
		b.stats(info("Service account", name).to("ServiceAccounts", ns, name))
	}
	b.line("\n-- POD TEMPLATE")
	for _, c := range spec.Containers {
		b.stats(info(c.Name, c.Image))
	}
	for _, v := range spec.Volumes {
		b.stats(volumeFact(v, ns))
	}
}

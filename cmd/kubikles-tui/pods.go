package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	v1 "k8s.io/api/core/v1"
	quantity "k8s.io/apimachinery/pkg/api/resource"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/duration"
	metrics "k8s.io/metrics/pkg/apis/metrics/v1beta1"
)

func state(s v1.ContainerState) string {
	if w := s.Waiting; w != nil {
		if w.Reason != "" {
			return w.Reason
		}
		return "Waiting"
	}
	if t := s.Terminated; t != nil {
		if t.Reason != "" {
			return t.Reason
		}
		if t.ExitCode == 0 {
			return "Completed"
		}
		return fmt.Sprintf("Exit %d", t.ExitCode)
	}
	if s.Running != nil {
		return "Running"
	}
	return "Unknown"
}
func podStatus(p *v1.Pod) string {
	if p.DeletionTimestamp != nil {
		return "Terminating"
	}
	if p.Status.Reason != "" {
		return p.Status.Reason
	}
	for i, s := range p.Status.InitContainerStatuses {
		if t := s.State.Terminated; t != nil && t.ExitCode == 0 {
			continue
		}
		if s.State.Running != nil && s.Started != nil && *s.Started {
			continue
		}
		if s.State.Running != nil || s.State.Waiting != nil && s.State.Waiting.Reason == "PodInitializing" {
			return fmt.Sprintf("Init:%d/%d", i, len(p.Spec.InitContainers))
		}
		return "Init:" + state(s.State)
	}
	for _, s := range p.Status.ContainerStatuses {
		if s.State.Waiting != nil || s.State.Terminated != nil && s.State.Terminated.ExitCode != 0 {
			return state(s.State)
		}
	}
	if p.Status.Phase == v1.PodSucceeded {
		return "Completed"
	}
	if p.Status.Phase == "" {
		return "Unknown"
	}
	return string(p.Status.Phase)
}

type usage struct {
	cpu, mem   int64
	containers map[string]usage
}

func (m model) metrics(ns string) map[string]usage {
	if m.api == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	d := resource{group: "metrics.k8s.io", version: "v1beta1", plural: "pods", scoped: true}
	raw, err := m.api.Get().AbsPath(d.path(ns)).DoRaw(ctx)
	var list metrics.PodMetricsList
	if err != nil || json.Unmarshal(raw, &list) != nil {
		return nil
	}
	out := map[string]usage{}
	for _, p := range list.Items {
		total := usage{containers: map[string]usage{}}
		for _, c := range p.Containers {
			total.containers[c.Name] = usage{cpu: c.Usage.Cpu().MilliValue(), mem: c.Usage.Memory().Value()}
			total.cpu += c.Usage.Cpu().MilliValue()
			total.mem += c.Usage.Memory().Value()
		}
		out[p.Namespace+"/"+p.Name] = total
	}
	return out
}
func podRow(p *v1.Pod, samples map[string]usage, now time.Time) row {
	r := row{name: p.Name, ns: p.Namespace, status: podStatus(p), object: p}
	var count, restarts int
	total := len(p.Spec.Containers)
	for _, c := range p.Spec.Containers {
		r.containers = append(r.containers, c.Name)
	}
	for _, c := range p.Status.ContainerStatuses {
		if c.Ready {
			count++
		}
		restarts += int(c.RestartCount)
	}
	for _, c := range p.Spec.InitContainers {
		r.containers = append(r.containers, c.Name)
		sidecar := c.RestartPolicy != nil && *c.RestartPolicy == v1.ContainerRestartPolicyAlways
		if sidecar {
			total++
		}
		for _, s := range p.Status.InitContainerStatuses {
			if s.Name == c.Name {
				restarts += int(s.RestartCount)
				if sidecar && s.Ready {
					count++
				}
				break
			}
		}
	}
	r.unhealthy = r.status != "Completed" && (count < total || r.status != "Running")
	cpu, mem, age := "-", "-", "-"
	if u, ok := samples[r.id()]; ok {
		r.cpuMillis, r.memoryBytes = u.cpu, u.mem
		r.usage = u.containers
		cpu = fmt.Sprintf("%dm", u.cpu)
		mem = fmt.Sprintf("%dMi", u.mem>>20)
	}
	if !p.CreationTimestamp.IsZero() {
		age = duration.HumanDuration(now.Sub(p.CreationTimestamp.Time))
	}
	r.fields = []field{{"Ready", fmt.Sprintf("%d/%d", count, total)}, {"Status", r.status}, {"Restarts", fmt.Sprint(restarts)}, {"Age", age}, {"CPU", cpu}, {"Memory", mem}, {"IP", p.Status.PodIP}, {"Node", p.Spec.NodeName}}
	r.detail = summary(r.fields)
	return r
}
func samplePod(i int, ns string) *v1.Pod {
	p := &v1.Pod{TypeMeta: meta.TypeMeta{Kind: "Pod", APIVersion: "v1"}, ObjectMeta: meta.ObjectMeta{Name: fmt.Sprintf("pod-%02d", i), Namespace: ns, CreationTimestamp: meta.NewTime(time.Now().Add(-time.Duration(i) * time.Hour))}}
	p.Spec.NodeName = "node-a"
	p.Status.PodIP = fmt.Sprintf("10.0.0.%d", i)
	p.Status.Phase = v1.PodRunning
	for _, name := range []string{"worker", "proxy"} {
		p.Spec.Containers = append(p.Spec.Containers, v1.Container{Name: name, Resources: v1.ResourceRequirements{Limits: v1.ResourceList{v1.ResourceCPU: quantity.MustParse("250m"), v1.ResourceMemory: quantity.MustParse("256Mi")}}, Image: "example/" + name + ":1.0"})
		p.Status.ContainerStatuses = append(p.Status.ContainerStatuses, v1.ContainerStatus{Name: name, Ready: true, State: v1.ContainerState{Running: &v1.ContainerStateRunning{}}})
	}
	p.Spec.Containers[0].Env = []v1.EnvVar{{Name: "REGION", Value: "west"}, {Name: "PASSWORD", ValueFrom: &v1.EnvVarSource{SecretKeyRef: &v1.SecretKeySelector{LocalObjectReference: v1.LocalObjectReference{Name: "credentials"}, Key: "password"}}}}
	if i == 3 {
		c := &p.Spec.Containers[0]
		c.Env = append(c.Env, v1.EnvVar{Name: "MODE", ValueFrom: &v1.EnvVarSource{ConfigMapKeyRef: &v1.ConfigMapKeySelector{LocalObjectReference: v1.LocalObjectReference{Name: "settings"}, Key: "mode"}}})
		c.VolumeMounts = []v1.VolumeMount{{Name: "config", MountPath: "/etc/worker", ReadOnly: true}}
		p.Spec.Volumes = []v1.Volume{{Name: "config", VolumeSource: v1.VolumeSource{ConfigMap: &v1.ConfigMapVolumeSource{LocalObjectReference: v1.LocalObjectReference{Name: "settings"}}}}}
		c.ReadinessProbe = &v1.Probe{ProbeHandler: v1.ProbeHandler{Exec: &v1.ExecAction{Command: []string{"check-ready"}}}, PeriodSeconds: 5, TimeoutSeconds: 1, FailureThreshold: 3}
	}
	if i%7 == 0 {
		p.Status.Phase = v1.PodPending
		p.Status.ContainerStatuses = nil
	} else if i%5 == 0 {
		c := &p.Status.ContainerStatuses[0]
		c.Ready = false
		c.RestartCount = 12
		c.State = v1.ContainerState{Waiting: &v1.ContainerStateWaiting{Reason: "CrashLoopBackOff"}}
		c.LastTerminationState.Terminated = &v1.ContainerStateTerminated{Reason: "OOMKilled", ExitCode: 137}
	}
	return p
}
func summary(fields []field) string {
	var parts []string
	for _, f := range fields {
		if f.value != "" {
			parts = append(parts, f.title+" "+f.value)
		}
	}
	return strings.Join(parts, "  ")
}

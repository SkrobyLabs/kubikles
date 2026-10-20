package k8s

import (
	"fmt"
	"sort"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/intstr"
)

// ResolveServicePortForward resolves the requested Service port against a
// backing pod, preferring ready pods. Ingress tunnels require readiness;
// ordinary forwards may also reach unready Running pods for debugging.
// A pod forward must use targetPort, not the Service's exposed port.
// Resolve again on reconnect because both the selected pod and named port may
// change during a rollout.
func (c *Client) ResolveServicePortForward(contextName, namespace, serviceName string, port int, requireReady bool) (string, int, error) {
	cs, err := c.getClientForContext(contextName)
	if err != nil {
		return "", 0, err
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	service, err := cs.CoreV1().Services(namespace).Get(ctx, serviceName, metav1.GetOptions{})
	if err != nil {
		return "", 0, fmt.Errorf("get service: %w", err)
	}
	if len(service.Spec.Selector) == 0 {
		return "", 0, fmt.Errorf("service %s has no pod selector", serviceName)
	}
	var selected *corev1.ServicePort
	for i := range service.Spec.Ports {
		sp := &service.Spec.Ports[i]
		if int(sp.Port) == port && (sp.Protocol == "" || sp.Protocol == corev1.ProtocolTCP) {
			selected = sp
			break
		}
	}
	if selected == nil {
		return "", 0, fmt.Errorf("service %s does not expose TCP port %d", serviceName, port)
	}
	pods, err := cs.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{LabelSelector: labels.Set(service.Spec.Selector).String()})
	if err != nil {
		return "", 0, err
	}
	sort.Slice(pods.Items, func(i, j int) bool {
		if podReady(pods.Items[i]) != podReady(pods.Items[j]) {
			return podReady(pods.Items[i])
		}
		return pods.Items[i].Name < pods.Items[j].Name
	})
	for _, pod := range pods.Items {
		if pod.Status.Phase != corev1.PodRunning || pod.DeletionTimestamp != nil {
			continue
		}
		if requireReady && !podReady(pod) {
			continue
		}
		target, err := serviceTargetPort(*selected, pod)
		if err == nil {
			return pod.Name, target, nil
		}
	}
	state := "running"
	if requireReady {
		state = "ready"
	}
	return "", 0, fmt.Errorf("service %s has no %s backing pod with a valid target for TCP port %d", serviceName, state, port)
}

func podReady(pod corev1.Pod) bool {
	for _, condition := range pod.Status.Conditions {
		if condition.Type == corev1.PodReady && condition.Status == corev1.ConditionTrue {
			return true
		}
	}
	return false
}

func serviceTargetPort(port corev1.ServicePort, pod corev1.Pod) (int, error) {
	if port.TargetPort.Type == intstr.String {
		for _, container := range pod.Spec.Containers {
			for _, candidate := range container.Ports {
				if candidate.Name == port.TargetPort.StrVal &&
					(candidate.Protocol == "" || candidate.Protocol == corev1.ProtocolTCP) &&
					candidate.ContainerPort > 0 && candidate.ContainerPort <= 65535 {
					return int(candidate.ContainerPort), nil
				}
			}
		}
		return 0, fmt.Errorf("pod %s has no TCP container port %q", pod.Name, port.TargetPort.StrVal)
	}
	target := port.TargetPort.IntVal
	if target == 0 {
		target = port.Port
	}
	if target < 1 || target > 65535 {
		return 0, fmt.Errorf("invalid service target port %d", target)
	}
	return int(target), nil
}

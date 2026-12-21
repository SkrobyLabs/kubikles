package k8s

import (
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
)

func TestResolveServicePortForwardTargetsReadyPodPort(t *testing.T) {
	service := &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{Name: "ingress", Namespace: "test-ns"},
		Spec: corev1.ServiceSpec{
			Selector: map[string]string{"app": "ingress"},
			Ports:    []corev1.ServicePort{{Port: 443, Protocol: corev1.ProtocolTCP, TargetPort: intstr.FromString("secure")}},
		},
	}
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "ready", Namespace: "test-ns", Labels: map[string]string{"app": "ingress"}},
		Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "ingress", Ports: []corev1.ContainerPort{{Name: "secure", ContainerPort: 8443}}}}},
		Status:     corev1.PodStatus{Phase: corev1.PodRunning, Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}}},
	}
	unready := pod.DeepCopy()
	unready.Name = "aaa-not-ready"
	unready.Status.Conditions = nil
	client := newTestClient(service, pod, unready)
	name, port, err := client.ResolveServicePortForward("test-context", "test-ns", "ingress", 443, true)
	if err != nil {
		t.Fatal(err)
	}
	if name != "ready" || port != 8443 {
		t.Fatalf("got %s:%d", name, port)
	}
	if _, _, err := client.ResolveServicePortForward("test-context", "test-ns", "ingress", 80, true); err == nil {
		t.Fatal("unexposed port accepted")
	}
	// Saved pod ports remain literal even when absent from the Service
	// or when the same number maps to a different target.
	for _, saved := range []int{8443, 443} {
		name, port, err := client.ResolveServicePortForward("test-context", "test-ns", "ingress", saved, false)
		if err != nil || name != "ready" || port != saved {
			t.Fatalf("saved pod port %d: got %s:%d: %v", saved, name, port, err)
		}
	}
	// Debug forwards still work when every pod fails readiness, but ingress
	// profiles must not publish a route to an unready controller.
	client = newTestClient(service, unready)
	name, port, err = client.ResolveServicePortForward("test-context", "test-ns", "ingress", 443, false)
	if err != nil || name != unready.Name || port != 443 {
		t.Fatalf("debug forward to unready pod: %s:%d: %v", name, port, err)
	}
	if _, _, err := client.ResolveServicePortForward("test-context", "test-ns", "ingress", 443, true); err == nil {
		t.Fatal("ingress profile accepted unready controller")
	}
}

func TestServiceTargetPortNumericAndMissingNamed(t *testing.T) {
	port, err := serviceTargetPort(corev1.ServicePort{Port: 443, TargetPort: intstr.FromInt32(8443)}, corev1.Pod{})
	if err != nil || port != 8443 {
		t.Fatalf("%d: %v", port, err)
	}
	port, err = serviceTargetPort(corev1.ServicePort{Port: 443}, corev1.Pod{})
	if err != nil || port != 443 {
		t.Fatalf("%d: %v", port, err)
	}
	if _, err := serviceTargetPort(corev1.ServicePort{Port: 443, TargetPort: intstr.FromString("missing")}, corev1.Pod{}); err == nil {
		t.Fatal("missing named target must fail, not forward service port directly")
	}
}

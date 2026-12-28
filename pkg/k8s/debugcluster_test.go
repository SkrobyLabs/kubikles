//go:build debugcluster

package k8s

import (
	"context"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// Keep the sizing display in DebugClusterPanel aligned with the generator.
func TestSimulationPreviewCounts(t *testing.T) {
	if n := len(generateNetworkObjects("preview")) + len(generatePolicyObjects("preview")); n != 78 {
		t.Fatalf("preview expected 78 supporting objects per namespace, got %d", n)
	}
	cfg := DebugClusterConfig{Namespaces: 2, Pods: 3, Deployments: 2, StatefulSets: 1, Nodes: 1}
	cs, err := buildFakeClientset(cfg)
	if err != nil {
		t.Fatal(err)
	}
	pods, err := cs.CoreV1().Pods("").List(context.Background(), metav1.ListOptions{})
	if err != nil || len(pods.Items) != 24 {
		t.Fatalf("pods: got %d, %v", len(pods.Items), err)
	}
	events, err := cs.CoreV1().Events("").List(context.Background(), metav1.ListOptions{})
	if err != nil || len(events.Items) != 20 {
		t.Fatalf("events: got %d, %v", len(events.Items), err)
	}
}

package issuedetector

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestLocalPluginExternalPodRule(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "examples", "plugins", "external", "pod-app-label.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	spec, err := ParseLabelRule(data)
	if err != nil {
		t.Fatal(err)
	}
	const key = "app.kubernetes.io/name"
	pods := []corev1.Pod{
		{ObjectMeta: metav1.ObjectMeta{Namespace: "ops", Name: "api", Labels: map[string]string{key: "checkout"}}},
		{ObjectMeta: metav1.ObjectMeta{Namespace: "ops", Name: "worker"}},
		{ObjectMeta: metav1.ObjectMeta{Namespace: "ops", Name: "empty", Labels: map[string]string{key: ""}}},
	}
	items, err := spec.Rule("local:"+spec.ID).Evaluate(t.Context(), mockCache(map[string]any{"pods": pods}))
	if err != nil || len(items) != 2 || items[0].Description != "Pod ops/worker has no app.kubernetes.io/name label." ||
		items[1].Resource.Name != "empty" || items[0].RuleID != "local:pod-app-label" {
		t.Fatal(items, err)
	}
}

func TestLocalPluginLabelRule(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "examples", "plugins", "team-ownership.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	const id = "local:usr-team-001"
	spec, err := ParseLabelRule(data)
	if err != nil {
		t.Fatal(err)
	}
	rule := spec.Rule(id)
	if rule.Severity() != SeverityWarning || !slices.Equal(rule.RequiredResources(), []string{"deployments"}) {
		t.Fatal("incorrect severity or resource access")
	}
	deployment := func(ns, name string, labels map[string]string) appsv1.Deployment {
		return appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: name, Labels: labels}}
	}
	cache := mockCache(map[string]any{"deployments": []appsv1.Deployment{
		deployment("ops", "api", nil),
		deployment("web", "api", map[string]string{"team": "frontend"}),
		deployment("shop", "worker", map[string]string{"team": ""}),
		deployment("payments", "queue", map[string]string{"app": "checkout"}),
		deployment("analytics", "processor", map[string]string{"team": "null"}),
	}})
	items, err := rule.Evaluate(context.Background(), cache)
	if err != nil || len(items) != 3 {
		t.Fatalf("%v %#v", err, items)
	}
	for i, name := range []string{"ops/api", "shop/worker", "payments/queue"} {
		f := items[i]
		if f.Resource.Kind != "Deployment" || f.Resource.Namespace+"/"+f.Resource.Name != name || f.RuleID != id ||
			f.Description != "Deployment "+name+" has no owning team." || f.SuggestedFix == "" {
			t.Fatalf("bad finding %#v", f)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if list, err := rule.Evaluate(ctx, cache); !errors.Is(err, context.Canceled) || len(list) != 0 {
		t.Fatal("canceled scan returned findings")
	}

	// A domain prefix is part of a Kubernetes label key, not a nested field.
	const key = "example.org/owning-team"
	qualified := strings.Replace(string(data), ".metadata.labels.team", labelPrefix+key, 1)
	with := metav1.ObjectMeta{Name: "owned", Labels: map[string]string{key: "team-a"}}
	without := metav1.ObjectMeta{Name: "unowned"}
	for resource, objects := range map[string]any{
		"pods":         []corev1.Pod{{ObjectMeta: with}, {ObjectMeta: without}},
		"statefulsets": []appsv1.StatefulSet{{ObjectMeta: with}, {ObjectMeta: without}},
		"daemonsets":   []appsv1.DaemonSet{{ObjectMeta: with}, {ObjectMeta: without}},
	} {
		check, err := ParseLabelRule([]byte(strings.ReplaceAll(qualified, "deployments", resource)))
		if err != nil {
			t.Fatal(err)
		}
		findings, err := check.Rule(id).Evaluate(context.Background(), mockCache(map[string]any{resource: objects}))
		if err != nil || len(findings) != 1 || findings[0].Resource.Name != "unowned" {
			t.Errorf("wrong %s findings: %v, %v", resource, findings, err)
		}
	}
}

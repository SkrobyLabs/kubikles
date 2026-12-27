package companion

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"kubikles/pkg/k8s"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

func TestSecretDetailNeverProjectsSecretFields(t *testing.T) {
	const sentinel = "DO-NOT-SERIALIZE-SECRET"
	secret := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "v1", "kind": "Secret", "data": map[string]any{"password": sentinel}, "stringData": map[string]any{"password": sentinel}, "unexpected": sentinel,
		"metadata": map[string]any{"name": "example", "namespace": "ns", "uid": "uid", "resourceVersion": "4", "annotations": map[string]any{"secret": sentinel, "kubectl.kubernetes.io/last-applied-configuration": sentinel}},
	}}
	kind := k8s.CompanionKind{GVR: schema.GroupVersionResource{Version: "v1", Resource: "secrets"}, Kind: "Secret", Label: "Secrets", Namespaced: true}
	encoded, err := json.Marshal(detailFor(secret, "ctx", kind))
	if err != nil {
		t.Fatalf("marshal detail: %v", err)
	}
	if strings.Contains(string(encoded), sentinel) || strings.Contains(string(encoded), "stringData") || strings.Contains(string(encoded), "\"data\"") || strings.Contains(string(encoded), "\"object\"") {
		t.Fatalf("secret detail leaked protected data: %s", encoded)
	}
}

func TestSecretSummaryAndForgedKindNeverBypassMetadataProjection(t *testing.T) {
	const sentinel = "SECRET-MUST-NOT-LEAVE-SERVICE"
	secret := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "v1", "kind": "ConfigMap", "data": map[string]any{"password": sentinel}, "stringData": map[string]any{"password": sentinel}, "unexpected": sentinel,
		"metadata": map[string]any{"name": "example", "namespace": "ns", "uid": "uid", "resourceVersion": "4", "annotations": map[string]any{"secret": sentinel}},
	}}
	kind := k8s.CompanionKind{GVR: schema.GroupVersionResource{Version: "v1", Resource: "secrets"}, Kind: "Secret", Label: "Secrets", Namespaced: true}
	for name, value := range map[string]any{"summary": summaryFor(secret, "ctx", kind), "detail": detailFor(secret, "ctx", kind)} {
		encoded, err := json.Marshal(value)
		if err != nil {
			t.Fatalf("marshal %s: %v", name, err)
		}
		if strings.Contains(string(encoded), sentinel) || strings.Contains(string(encoded), "stringData") || strings.Contains(string(encoded), "\\\"data\\\"") || strings.Contains(string(encoded), "\\\"object\\\"") || strings.Contains(string(encoded), "annotations") {
			t.Fatalf("secret %s leaked protected fields: %s", name, encoded)
		}
	}
}

func TestResourceQueryRejectsAmbiguousAndUnsafeTargets(t *testing.T) {
	cases := []string{
		"/resources?context=ctx&context=other&group=&version=v1&resource=pods&namespace=",
		"/resources?context=ctx&group=&version=v1&resource=pods/exec&namespace=",
		"/resources?context=ctx&group=&version=v1&resource=pods&namespace=&continue=" + strings.Repeat("x", 16*1024+1),
		"/resource?context=ctx&group=&version=v1&resource=pods&namespace=ns&name=pod&unknown=value",
	}
	for _, target := range cases {
		t.Run(target[:10], func(t *testing.T) {
			recorder := httptest.NewRecorder()
			request := httptest.NewRequest("GET", target, nil)
			if _, ok := resourceQuery(recorder, request, strings.HasPrefix(target, "/resource?")); ok {
				t.Fatal("unsafe request was accepted")
			}
			if recorder.Code != 400 {
				t.Fatalf("status = %d, want 400", recorder.Code)
			}
		})
	}
}

func TestResourceRoutesAuthenticateBeforeClusterAccess(t *testing.T) {
	e, mux, origin := testEpoch(t)
	paths := []string{
		"/companion/api/v1/contexts",
		"/companion/api/v1/namespaces?context=ctx",
		"/companion/api/v1/kinds?context=ctx",
		"/companion/api/v1/resources?context=ctx&group=&version=v1&resource=pods&namespace=",
		"/companion/api/v1/resource?context=ctx&group=&version=v1&resource=pods&namespace=ns&name=pod",
	}
	for _, path := range paths {
		request := httptest.NewRequest("GET", origin.String()+path, nil)
		request.Host = origin.Host
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, request)
		if response.Code != 401 || response.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("unauthenticated %s = %d headers=%v", path, response.Code, response.Header())
		}
	}
	cookie, _ := pairForTest(t, e, mux, origin)
	request := httptest.NewRequest("GET", origin.String()+paths[0], nil)
	request.Host = origin.Host
	request.AddCookie(cookie)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != 503 || !strings.Contains(response.Body.String(), "cluster_unavailable") {
		t.Fatalf("authenticated unavailable context route = %d: %s", response.Code, response.Body.String())
	}
}

func TestPodProjectionHandlesSparseInitAndTerminatingStatus(t *testing.T) {
	now := time.Now().UTC().Format(time.RFC3339)
	pod := &unstructured.Unstructured{Object: map[string]any{
		"metadata": map[string]any{"name": "pod", "namespace": "ns", "uid": "uid", "resourceVersion": "1", "creationTimestamp": now, "deletionTimestamp": now, "ownerReferences": []any{map[string]any{"apiVersion": "apps/v1", "kind": "ReplicaSet", "name": "owner", "uid": "owneruid", "controller": true}}},
		"spec":     map[string]any{"nodeName": "node-a", "containers": []any{map[string]any{"name": "app", "image": "app:v1"}}, "initContainers": []any{map[string]any{"name": "init", "image": "init:v1"}}},
		"status":   map[string]any{"phase": "Running", "containerStatuses": []any{map[string]any{"name": "app", "ready": true, "restartCount": int64(2), "state": map[string]any{"running": map[string]any{}}}}, "initContainerStatuses": []any{map[string]any{"name": "init", "ready": false, "restartCount": int64(1)}}},
	}}
	view := podView(pod)
	if view.Phase != "Terminating" || view.Ready != (Readiness{Ready: 1, Total: 1}) || view.Restarts != 3 || view.Node != "node-a" || view.Owner == nil || view.Owner.Name != "owner" || view.Owner.APIVersion != "apps/v1" {
		t.Fatalf("unexpected pod view: %#v", view)
	}
	if len(view.Containers) != 2 || view.Containers[0].Init || !view.Containers[0].Ready || !view.Containers[1].Init || view.Containers[1].Restarts != 1 {
		t.Fatalf("unexpected containers: %#v", view.Containers)
	}
	kind := k8s.CompanionKind{GVR: schema.GroupVersionResource{Version: "v1", Resource: "pods"}}
	summary := summaryFor(pod, "ctx", kind)
	if *summary.Status != view.Phase || *summary.Ready != view.Ready || *summary.Restarts != view.Restarts {
		t.Fatalf("list and detail disagree: %#v vs %#v", summary, view)
	}
}

func BenchmarkCompanionPodSummary(b *testing.B) {
	kind := k8s.CompanionKind{GVR: schema.GroupVersionResource{Version: "v1", Resource: "pods"}, Kind: "Pod", Label: "Pods", Namespaced: true}
	containers, statuses := []any{}, []any{}
	for _, name := range []string{"api", "metrics", "proxy"} {
		containers = append(containers, map[string]any{
			"name": name, "image": "registry.example.org/" + name + ":1.2.3",
			"env":       []any{map[string]any{"name": "LOG_LEVEL", "value": "info"}},
			"resources": map[string]any{"limits": map[string]any{"cpu": "100m", "memory": "128Mi"}},
		})
		statuses = append(statuses, map[string]any{
			"name": name, "ready": true, "restartCount": int64(2),
			"state": map[string]any{"running": map[string]any{"startedAt": "2026-01-01T00:00:00Z"}},
		})
	}
	pod := &unstructured.Unstructured{Object: map[string]any{
		"metadata": map[string]any{"name": "api", "namespace": "payments", "uid": "id", "resourceVersion": "9", "creationTimestamp": "2026-01-01T00:00:00Z"},
		"spec":     map[string]any{"containers": containers, "nodeName": "worker-a"},
		"status":   map[string]any{"phase": "Running", "containerStatuses": statuses},
	}}
	b.ReportAllocs()
	for b.Loop() {
		summaryFor(pod, "prod", kind)
	}
}

func TestGenericProjectionStripsManagedAndApplyMetadata(t *testing.T) {
	object := &unstructured.Unstructured{Object: map[string]any{"apiVersion": "example.test/v1", "kind": "Widget", "spec": map[string]any{"value": "kept"}, "extension": map[string]any{"preserved": true}, "metadata": map[string]any{"name": "widget", "uid": "uid", "resourceVersion": "2", "managedFields": []any{"removed"}, "annotations": map[string]any{"kubectl.kubernetes.io/last-applied-configuration": "removed", "safe": "kept"}}}}
	kind := k8s.CompanionKind{GVR: schema.GroupVersionResource{Group: "example.test", Version: "v1", Resource: "widgets"}, Kind: "Widget", Label: "Widgets", Namespaced: true}
	detail := detailFor(object, "ctx", kind)
	encoded, _ := json.Marshal(detail)
	if strings.Contains(string(encoded), "managedFields") || strings.Contains(string(encoded), "last-applied") || !strings.Contains(string(encoded), "kept") || !strings.Contains(string(encoded), "preserved") {
		t.Fatalf("generic projection was not sanitized: %s", encoded)
	}
}

func TestResourceSummariesAndPodDetailsHandleOptionalFields(t *testing.T) {
	t.Run("generic ready condition", func(t *testing.T) {
		object := &unstructured.Unstructured{Object: map[string]any{"metadata": map[string]any{"name": "widget"}, "status": map[string]any{"conditions": []any{map[string]any{"type": "Ready", "status": "True"}}}}}
		kind := k8s.CompanionKind{GVR: schema.GroupVersionResource{Group: "example.test", Version: "v1", Resource: "widgets"}, Kind: "Widget", Namespaced: true}
		summary := summaryFor(object, "ctx", kind)
		if summary.Status == nil || *summary.Status != "True" || summary.CreatedAt.IsZero() == false {
			t.Fatalf("generic ready summary = %#v", summary)
		}
	})
	t.Run("empty pod", func(t *testing.T) {
		pod := &unstructured.Unstructured{Object: map[string]any{"metadata": map[string]any{"name": "pod", "namespace": "ns"}, "status": map[string]any{"phase": "Succeeded"}}}
		kind := k8s.CompanionKind{GVR: schema.GroupVersionResource{Version: "v1", Resource: "pods"}, Kind: "Pod", Namespaced: true}
		detail := detailFor(pod, "ctx", kind)
		if detail.Pod == nil || detail.Pod.Phase != "Succeeded" || detail.Pod.Ready != (Readiness{}) || detail.Pod.Restarts != 0 || len(detail.Pod.Containers) != 0 {
			t.Fatalf("sparse pod detail = %#v", detail.Pod)
		}
		summary := summaryFor(pod, "ctx", kind)
		if summary.Status == nil || *summary.Status != "Succeeded" || summary.Ready == nil || summary.Restarts == nil {
			t.Fatalf("sparse pod summary = %#v", summary)
		}
	})
}

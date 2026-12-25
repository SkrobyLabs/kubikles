package companion

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic/fake"
	kt "k8s.io/client-go/testing"

	"kubikles/pkg/k8s"
)

func TestBuiltinActionPlanKeepsScaleCountsAndZero(t *testing.T) {
	source := &unstructured.Unstructured{Object: map[string]any{"kind": "Deployment", "spec": map[string]any{"replicas": int64(3)}}}
	identity := ResourceIdentity{UID: "uid", ResourceVersion: "1"}
	zero := int32(0)
	plan, err := builtinActionPlan(actionPreviewInput{ActionID: "workload.scale", Mode: "single", Replicas: &zero}, identity, source, ActionOption{Label: "Scale"})
	if err != nil || plan.currentReplicas == nil || *plan.currentReplicas != 3 || plan.requestedReplicas == nil || *plan.requestedReplicas != 0 {
		t.Fatalf("plan=%#v err=%v", plan, err)
	}
	preview := previewFromPlan(plan, "token", testActionExpiry)
	if preview.CurrentReplicas == nil || *preview.CurrentReplicas != 3 || preview.RequestedReplicas == nil || *preview.RequestedReplicas != 0 {
		t.Fatalf("preview=%#v", preview)
	}
}

func TestManualJobUsesTrustedTemplateAndRequestAnnotations(t *testing.T) {
	requestID := "12345678-1234-1234-1234-123456789012"
	source := &unstructured.Unstructured{Object: map[string]any{
		"metadata": map[string]any{"name": "nightly", "namespace": "ops", "uid": "cron-uid"},
		"spec":     map[string]any{"jobTemplate": map[string]any{"spec": map[string]any{"template": map[string]any{"spec": map[string]any{"containers": []any{map[string]any{"name": "app"}}}}}}},
	}}
	job, err := manualJob(source, requestID)
	if err != nil || job.GetName() != "nightly-manual-12345678" || job.GetAnnotations()["kubikles.io/action-request"] != requestID || job.GetAnnotations()["kubikles.io/action-source-uid"] != "cron-uid" {
		t.Fatalf("job=%#v err=%v", job, err)
	}
	annotations, _, _ := unstructured.NestedStringMap(job.Object, "spec", "template", "metadata", "annotations")
	if annotations["kubikles.io/action-request"] != requestID || annotations["kubikles.io/action-source-uid"] != "cron-uid" {
		t.Fatalf("template annotations=%v", annotations)
	}
}

func TestExecuteBuiltinMutatesOnlyItsConfirmedAction(t *testing.T) {
	tests := []struct {
		name, group, resource, action string
		object                        map[string]any
		wantCreate                    bool
	}{
		{"deployment restart", "apps", "deployments", "workload.restart", map[string]any{"spec": map[string]any{"template": map[string]any{"metadata": map[string]any{}}}}, false},
		{"deployment scale", "apps", "deployments", "workload.scale", map[string]any{"spec": map[string]any{"replicas": int64(3)}}, false},
		{"statefulset restart", "apps", "statefulsets", "workload.restart", map[string]any{"spec": map[string]any{"template": map[string]any{"metadata": map[string]any{}}}}, false},
		{"statefulset scale", "apps", "statefulsets", "workload.scale", map[string]any{"spec": map[string]any{"replicas": int64(3)}}, false},
		{"daemonset restart", "apps", "daemonsets", "workload.restart", map[string]any{"spec": map[string]any{"template": map[string]any{"metadata": map[string]any{}}}}, false},
		{"cronjob suspend", "batch", "cronjobs", "cronjob.suspend", map[string]any{"spec": map[string]any{}}, false},
		{"cronjob resume", "batch", "cronjobs", "cronjob.resume", map[string]any{"spec": map[string]any{"suspend": true}}, false},
		{"cronjob run", "batch", "cronjobs", "cronjob.run", map[string]any{"spec": map[string]any{"jobTemplate": map[string]any{"spec": map[string]any{"template": map[string]any{"spec": map[string]any{"containers": []any{map[string]any{"name": "app"}}}}}}}}, true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			identity := ResourceIdentity{Context: "ctx", Group: test.group, Version: "v1", Resource: test.resource, Namespace: "ns", Name: "workload", UID: "uid", ResourceVersion: "1"}
			object := map[string]any{"apiVersion": test.group + "/v1", "kind": "Workload", "metadata": map[string]any{"name": identity.Name, "namespace": identity.Namespace, "uid": identity.UID, "resourceVersion": identity.ResourceVersion, "generation": int64(3)}}
			for key, value := range test.object {
				object[key] = value
			}
			source := &unstructured.Unstructured{Object: object}
			client := fake.NewSimpleDynamicClient(runtime.NewScheme())
			gvr := schema.GroupVersionResource{Group: identity.Group, Version: identity.Version, Resource: identity.Resource}
			if err := client.Tracker().Create(gvr, source, identity.Namespace); err != nil {
				t.Fatal(err)
			}
			plan := actionPlan{identity: identity, actionID: test.action}
			if test.action == "workload.scale" {
				requested := int32(0)
				plan.requestedReplicas = &requested
			}
			mutated, err := executeBuiltin(context.Background(), &k8s.CompanionClients{Dynamic: client}, plan, source, "12345678-1234-1234-1234-123456789012")
			if err != nil || mutated == nil {
				t.Fatalf("mutation=%#v err=%v", mutated, err)
			}
			if test.wantCreate {
				if mutated.GetKind() != "Job" || mutated.GetAnnotations()["kubikles.io/action-source-uid"] != identity.UID {
					t.Fatalf("created job=%#v", mutated.Object)
				}
			} else {
				for _, action := range client.Actions() {
					if action.GetVerb() == "create" && action.GetResource().Resource == "jobs" {
						t.Fatal("non-run action created a Job")
					}
				}
			}
		})
	}
}

func TestExecuteBuiltinReturnsAcceptedMutationGeneration(t *testing.T) {
	identity := ResourceIdentity{Context: "ctx", Group: "apps", Version: "v1", Resource: "deployments", Namespace: "ns", Name: "workload", UID: "uid", ResourceVersion: "1"}
	source := &unstructured.Unstructured{Object: map[string]any{"apiVersion": "apps/v1", "kind": "Deployment", "metadata": map[string]any{"name": identity.Name, "namespace": identity.Namespace, "uid": identity.UID, "resourceVersion": identity.ResourceVersion, "generation": int64(3)}, "spec": map[string]any{"replicas": int64(1)}}}
	client := fake.NewSimpleDynamicClient(runtime.NewScheme(), source)
	client.PrependReactor("patch", "deployments", func(kt.Action) (bool, runtime.Object, error) {
		return true, &unstructured.Unstructured{Object: map[string]any{"apiVersion": "apps/v1", "kind": "Deployment", "metadata": map[string]any{"name": identity.Name, "namespace": identity.Namespace, "uid": identity.UID, "resourceVersion": "2", "generation": int64(4)}}}, nil
	})
	requested := int32(2)
	mutated, err := executeBuiltin(context.Background(), &k8s.CompanionClients{Dynamic: client}, actionPlan{identity: identity, actionID: "workload.scale", requestedReplicas: &requested}, source, "12345678-1234-1234-1234-123456789012")
	if err != nil || mutated.GetGeneration() != 4 {
		t.Fatalf("mutation generation=%d err=%v", mutated.GetGeneration(), err)
	}
}

func TestActionEndpointUsesAuthenticatedPreviewAndMutationResponseGeneration(t *testing.T) {
	patches := 0
	resourceVersion := "1"
	deployment := func() map[string]any {
		return map[string]any{"apiVersion": "apps/v1", "kind": "Deployment", "metadata": map[string]any{"name": "workload", "namespace": "ns", "uid": "deployment-uid", "resourceVersion": resourceVersion, "generation": int64(3)}, "spec": map[string]any{"replicas": int64(1), "template": map[string]any{"metadata": map[string]any{}}}}
	}
	server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		switch r.URL.Path {
		case "/apis/apps/v1":
			writeKubeJSON(w, map[string]any{"groupVersion": "apps/v1", "resources": []any{map[string]any{"name": "deployments", "kind": "Deployment", "namespaced": true, "verbs": []string{"get", "list", "patch"}}}})
		case "/apis/apps/v1/namespaces/ns/deployments/workload":
			if r.Method == http.MethodPatch {
				patches++
				resourceVersion = "2"
				patched := deployment()
				patched["metadata"].(map[string]any)["generation"] = int64(4)
				writeKubeJSON(w, patched)
				return true
			}
			writeKubeJSON(w, deployment())
		default:
			return false
		}
		return true
	})
	defer server.Close()
	e, mux, origin := resourceRouteEpoch(t, server.URL)
	cookieA, sessionA := pairForTest(t, e, mux, origin)
	cookieB, _ := pairForTest(t, e, mux, origin)
	identity := ResourceIdentity{Context: "ctx", Group: "apps", Version: "v1", Resource: "deployments", Namespace: "ns", Name: "workload", UID: "deployment-uid", ResourceVersion: "1"}
	request := func(cookie *http.Cookie, csrf, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, origin.String()+path, strings.NewReader(body))
		r.Host = origin.Host
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin.String())
		r.Header.Set("X-Companion-CSRF", csrf)
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	payload, _ := json.Marshal(actionPreviewInput{Identity: identity, ActionID: "workload.scale", Mode: "single", Replicas: int32Pointer(2)})
	unauthenticated := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/resource-actions/preview", strings.NewReader(string(payload)))
	unauthenticated.Host = origin.Host
	unauthenticated.Header.Set("Origin", origin.String())
	unauthenticated.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, unauthenticated)
	if w.Code != http.StatusUnauthorized || patches != 0 {
		t.Fatalf("unauthenticated preview status=%d patches=%d", w.Code, patches)
	}
	previewResponse := request(cookieA, sessionA.CSRFToken, "/companion/api/v1/resource-actions/preview", string(payload))
	var preview struct {
		Data ActionPreview `json:"data"`
	}
	if previewResponse.Code != http.StatusOK || json.Unmarshal(previewResponse.Body.Bytes(), &preview) != nil || !preview.Data.Allowed || preview.Data.PreviewToken == "" {
		t.Fatalf("preview status=%d body=%s", previewResponse.Code, previewResponse.Body.String())
	}
	requestID := "12345678-1234-1234-1234-123456789012"
	execution := request(cookieA, sessionA.CSRFToken, "/companion/api/v1/resource-actions/execute", `{"previewToken":"`+preview.Data.PreviewToken+`","requestId":"`+requestID+`"}`)
	var outcome struct {
		Data ActionOutcome `json:"data"`
	}
	if execution.Code != http.StatusOK || json.Unmarshal(execution.Body.Bytes(), &outcome) != nil || outcome.Data.Outcome != "accepted" || outcome.Data.Generation == nil || *outcome.Data.Generation != 4 || patches != 1 {
		t.Fatalf("execute status=%d outcome=%#v patches=%d body=%s", execution.Code, outcome.Data, patches, execution.Body.String())
	}
	resultRequest := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/resource-actions/result?requestId="+requestID, nil)
	resultRequest.Host = origin.Host
	resultRequest.AddCookie(cookieA)
	result := httptest.NewRecorder()
	mux.ServeHTTP(result, resultRequest)
	if result.Code != http.StatusOK || patches != 1 {
		t.Fatalf("result status=%d dispatched=%d times", result.Code, patches)
	}
	crossSession := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/resource-actions/result?requestId="+requestID, nil)
	crossSession.Host = origin.Host
	crossSession.AddCookie(cookieB)
	result = httptest.NewRecorder()
	mux.ServeHTTP(result, crossSession)
	if result.Code != http.StatusNotFound {
		t.Fatalf("cross-session result = %d: %s", result.Code, result.Body.String())
	}
	e.registry.revoke(sessionA.ID)
	result = httptest.NewRecorder()
	mux.ServeHTTP(result, resultRequest)
	if result.Code != http.StatusUnauthorized {
		t.Fatalf("revoked result = %d: %s", result.Code, result.Body.String())
	}
}

func int32Pointer(value int32) *int32 { return &value }

var testActionExpiry = mustActionTime("2026-10-04T12:01:00Z")

func mustActionTime(value string) (resultTime time.Time) {
	resultTime, _ = time.Parse(time.RFC3339, value)
	return resultTime
}

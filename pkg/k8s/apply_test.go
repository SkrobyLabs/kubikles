package k8s

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
)

func TestReviewYAMLUsesDryRunAndReturnsFieldPaths(t *testing.T) {
	var requests atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Method != "POST" || r.URL.Path != "/apis/apps/v1/namespaces/shop/deployments" || r.URL.Query().Get("dryRun") != "All" || r.URL.Query().Get("fieldValidation") != "Strict" {
			t.Errorf("unexpected review %s %s", r.Method, r.URL)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(422)
		_, _ = w.Write([]byte(`{"apiVersion":"v1","kind":"Status","status":"Failure","message":"invalid","reason":"Invalid","details":{"kind":"Deployment","causes":[{"reason":"FieldValueInvalid","message":"must be positive","field":"spec.replicas"}]},"code":422}`))
	}))
	defer api.Close()
	home := t.TempDir()
	t.Setenv("HOME", home)
	path := filepath.Join(home, ".kube", "config")
	writeTestKubeconfig(t, path, "draft", api.URL, "")
	t.Setenv("KUBECONFIG", path)
	client := &Client{currentContext: "other"}
	issues, err := client.ReviewYAML("draft", `apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  namespace: shop
spec:
  replicas: -1`)
	if err != nil || len(issues) != 1 || issues[0]["field"] != "spec.replicas" || issues[0]["message"] != "must be positive" || requests.Load() != 1 {
		t.Fatalf("got %v, %v (%d requests)", issues, err, requests.Load())
	}
}

package companion

import (
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestContextNamesAreOpaqueKubeconfigKeys(t *testing.T) {
	for _, name := range []string{"arn:aws:eks:eu-west-1:123456789012:cluster/example", "team/development"} {
		t.Run(name, func(t *testing.T) {
			q := url.Values{"context": {name}, "namespace": {"default"}, "name": {"pod"}, "uid": {"uid"}}
			w := httptest.NewRecorder()
			if got, ok := requiredQuery(w, httptest.NewRequest("GET", "/?"+q.Encode(), nil), "context"); !ok || got != name {
				t.Fatalf("context rejected: %s", w.Body.String())
			}
			w = httptest.NewRecorder()
			if got, ok := evictionTargetQuery(w, httptest.NewRequest("GET", "/?"+q.Encode(), nil)); !ok || got.context != name {
				t.Fatalf("eviction context rejected: %s", w.Body.String())
			}
			q.Set("container", "main")
			w = httptest.NewRecorder()
			if got, ok := podLogsQuery(w, httptest.NewRequest("GET", "/?"+q.Encode(), nil)); !ok || got.context != name {
				t.Fatalf("logs context rejected: %s", w.Body.String())
			}
			q.Del("container")
			q.Set("group", "")
			q.Set("version", "v1")
			q.Set("resource", "pods")
			w = httptest.NewRecorder()
			if got, ok := resourceQuery(w, httptest.NewRequest("GET", "/?"+q.Encode(), nil), true); !ok || got.context != name {
				t.Fatalf("resource context rejected: %s", w.Body.String())
			}
			q.Set("name", "bad/name")
			if _, ok := resourceQuery(httptest.NewRecorder(), httptest.NewRequest("GET", "/?"+q.Encode(), nil), true); ok {
				t.Fatal("resource path validation weakened")
			}
		})
	}
	for _, name := range []string{"", "bad\ncontext", "bad\x00context", string([]byte{0xff})} {
		if validateContext(name) == nil {
			t.Fatalf("invalid context accepted: %q", name)
		}
	}
}

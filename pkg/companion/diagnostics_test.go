package companion

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"kubikles/pkg/debug"
	"kubikles/pkg/events"
)

func TestResourceDiagnostics(t *testing.T) {
	var records [][]interface{}
	debug.Init(events.EmitterFunc(func(_ string, data ...interface{}) { records = append(records, data) }))
	t.Cleanup(func() { debug.SetEnabled(false); debug.Init(&events.NoopEmitter{}) })
	handler := resourceDiagnostics(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeAPIError(w, 503, "cluster_unavailable", "cluster is unavailable", true)
	}))
	request := httptest.NewRequest("GET", "/companion/api/v1/resources?context=team%2Fdev&resource=pods&continue=secret-page&token=secret-token", nil)
	request.Header.Set("Cookie", "session=secret-cookie")
	handler.ServeHTTP(httptest.NewRecorder(), request)
	if len(records) != 0 {
		t.Fatal("logged while disabled")
	}
	debug.SetEnabled(true)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != 503 || len(records) != 2 {
		t.Fatalf("status %d, records %d", response.Code, len(records))
	}
	details := records[1][2].(map[string]interface{})
	if details["context"] != "team/dev" || details["status"] != 503 || details["errorCode"] != "cluster_unavailable" {
		t.Fatalf("missing diagnostics: %v", details)
	}
	if _, mutated := records[0][2].(map[string]interface{})["status"]; mutated {
		t.Fatal("start event was mutated")
	}
	encoded, _ := json.Marshal(records)
	if strings.Contains(string(encoded), "secret-") {
		t.Fatal("diagnostics leaked credentials or continuation")
	}
	ctx, cancel := context.WithCancel(request.Context())
	cancel()
	resourceDiagnostics(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})).ServeHTTP(httptest.NewRecorder(), request.WithContext(ctx))
	cancelled := records[len(records)-1][2].(map[string]interface{})
	if cancelled["status"] != 0 || cancelled["responseWritten"] != false || cancelled["cancelled"] != true {
		t.Fatalf("misleading cancellation: %v", cancelled)
	}

}

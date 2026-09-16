package companion

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEvictionRouteSendsOnePolicyV1RequestWithUIDAndResourceVersion(t *testing.T) {
	posts := 0
	server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		switch r.URL.Path {
		case "/api/v1/namespaces/ns/pods/pod":
			writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "pod", "namespace": "ns", "uid": "uid", "resourceVersion": "7"}})
			return true
		case "/api/v1/namespaces/ns/pods/pod/eviction":
			posts++
			var eviction map[string]any
			if err := json.NewDecoder(r.Body).Decode(&eviction); err != nil {
				t.Fatal(err)
			}
			if eviction["apiVersion"] != "policy/v1" || eviction["kind"] != "Eviction" {
				t.Fatalf("eviction=%v", eviction)
			}
			options := eviction["deleteOptions"].(map[string]any)
			preconditions := options["preconditions"].(map[string]any)
			if preconditions["uid"] != "uid" || preconditions["resourceVersion"] != "7" {
				t.Fatalf("preconditions=%v", preconditions)
			}
			w.WriteHeader(http.StatusCreated)
			return true
		}
		return false
	})
	defer server.Close()
	e, mux, origin := resourceRouteEpoch(t, server.URL)
	e.actions = newEvictionStore(e.service.now, e.service.entropy)
	e.registry.actions = e.actions
	cookie, session := pairForTest(t, e, mux, origin)
	previewRequest := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/pods/eviction-preview?context=ctx&namespace=ns&name=pod&uid=uid", nil)
	previewRequest.Host = origin.Host
	previewRequest.AddCookie(cookie)
	previewResponse := httptest.NewRecorder()
	mux.ServeHTTP(previewResponse, previewRequest)
	var preview struct {
		Data EvictionPreview "json:\"data\""
	}
	if previewResponse.Code != http.StatusOK || json.Unmarshal(previewResponse.Body.Bytes(), &preview) != nil || preview.Data.PreviewToken == "" {
		t.Fatalf("preview status=%d body=%s", previewResponse.Code, previewResponse.Body.String())
	}
	body := bytes.NewBufferString("{\"previewToken\":\"" + preview.Data.PreviewToken + "\",\"requestId\":\"00000000-0000-4000-8000-000000000000\"}")
	action := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pods/evictions", body)
	action.Host = origin.Host
	action.Header.Set("Content-Type", "application/json")
	action.Header.Set("Origin", origin.String())
	action.Header.Set("X-Companion-CSRF", session.CSRFToken)
	action.AddCookie(cookie)
	result := httptest.NewRecorder()
	mux.ServeHTTP(result, action)
	if result.Code != http.StatusOK || posts != 1 || !strings.Contains(result.Body.String(), "\"outcome\":\"accepted\"") {
		t.Fatalf("status=%d posts=%d body=%s", result.Code, posts, result.Body.String())
	}
}

func TestEvictionRouteStopsStaleResourceBeforeDispatch(t *testing.T) {
	gets, posts := 0, 0
	server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		switch r.URL.Path {
		case "/api/v1/namespaces/ns/pods/pod":
			gets++
			rv := "1"
			if gets > 1 {
				rv = "2"
			}
			writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "pod", "namespace": "ns", "uid": "uid", "resourceVersion": rv}})
			return true
		case "/api/v1/namespaces/ns/pods/pod/eviction":
			posts++
			w.WriteHeader(http.StatusCreated)
			return true
		}
		return false
	})
	defer server.Close()
	e, mux, origin := resourceRouteEpoch(t, server.URL)
	e.actions = newEvictionStore(e.service.now, e.service.entropy)
	e.registry.actions = e.actions
	cookie, session := pairForTest(t, e, mux, origin)
	previewRequest := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/pods/eviction-preview?context=ctx&namespace=ns&name=pod&uid=uid", nil)
	previewRequest.Host = origin.Host
	previewRequest.AddCookie(cookie)
	previewResponse := httptest.NewRecorder()
	mux.ServeHTTP(previewResponse, previewRequest)
	var preview struct {
		Data EvictionPreview "json:\"data\""
	}
	_ = json.Unmarshal(previewResponse.Body.Bytes(), &preview)
	action := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pods/evictions", bytes.NewBufferString("{\"previewToken\":\""+preview.Data.PreviewToken+"\",\"requestId\":\"00000000-0000-4000-8000-000000000001\"}"))
	action.Host = origin.Host
	action.Header.Set("Content-Type", "application/json")
	action.Header.Set("Origin", origin.String())
	action.Header.Set("X-Companion-CSRF", session.CSRFToken)
	action.AddCookie(cookie)
	result := httptest.NewRecorder()
	mux.ServeHTTP(result, action)
	if result.Code != http.StatusConflict || posts != 0 || !strings.Contains(result.Body.String(), "stale_resource") {
		t.Fatalf("status=%d posts=%d body=%s", result.Code, posts, result.Body.String())
	}
}

func TestEvictionMutationRejectsUnauthenticatedAndInvalidRequestsBeforeDispatch(t *testing.T) {
	posts := 0
	server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		switch r.URL.Path {
		case "/api/v1/namespaces/ns/pods/pod":
			writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "pod", "namespace": "ns", "uid": "uid", "resourceVersion": "1"}})
			return true
		case "/api/v1/namespaces/ns/pods/pod/eviction":
			posts++
			w.WriteHeader(http.StatusCreated)
			return true
		}
		return false
	})
	defer server.Close()
	e, mux, origin := resourceRouteEpoch(t, server.URL)
	e.actions = newEvictionStore(e.service.now, e.service.entropy)
	e.registry.actions = e.actions
	cookie, session := pairForTest(t, e, mux, origin)
	previewRequest := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/pods/eviction-preview?context=ctx&namespace=ns&name=pod&uid=uid", nil)
	previewRequest.Host = origin.Host
	previewRequest.AddCookie(cookie)
	previewResponse := httptest.NewRecorder()
	mux.ServeHTTP(previewResponse, previewRequest)
	var preview struct {
		Data EvictionPreview `json:"data"`
	}
	if previewResponse.Code != http.StatusOK || json.Unmarshal(previewResponse.Body.Bytes(), &preview) != nil {
		t.Fatalf("preview=%d %s", previewResponse.Code, previewResponse.Body.String())
	}
	request := func(body string, authenticate, originHeader, csrf bool) *http.Request {
		r := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pods/evictions", bytes.NewBufferString(body))
		r.Host = origin.Host
		r.Header.Set("Content-Type", "application/json")
		if authenticate {
			r.AddCookie(cookie)
		}
		if originHeader {
			r.Header.Set("Origin", origin.String())
		}
		if csrf {
			r.Header.Set("X-Companion-CSRF", session.CSRFToken)
		}
		return r
	}
	valid := `{"previewToken":"` + preview.Data.PreviewToken + `","requestId":"00000000-0000-4000-8000-000000000002"}`
	for name, r := range map[string]*http.Request{
		"missing auth":   request(valid, false, true, true),
		"missing origin": request(valid, true, false, true),
		"missing csrf":   request(valid, true, true, false),
		"unknown field":  request(valid[:len(valid)-1]+`,"unexpected":true}`, true, true, true),
	} {
		t.Run(name, func(t *testing.T) {
			result := httptest.NewRecorder()
			mux.ServeHTTP(result, r)
			if result.Code < http.StatusBadRequest || posts != 0 || strings.Contains(result.Body.String(), "sentinel") {
				t.Fatalf("status=%d posts=%d body=%s", result.Code, posts, result.Body.String())
			}
		})
	}
}

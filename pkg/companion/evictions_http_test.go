package companion

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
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
	replay := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pods/evictions", bytes.NewBufferString("{\"previewToken\":\""+preview.Data.PreviewToken+"\",\"requestId\":\"00000000-0000-4000-8000-000000000000\"}"))
	replay.Host = origin.Host
	replay.Header.Set("Content-Type", "application/json")
	replay.Header.Set("Origin", origin.String())
	replay.Header.Set("X-Companion-CSRF", session.CSRFToken)
	replay.AddCookie(cookie)
	replayed := httptest.NewRecorder()
	mux.ServeHTTP(replayed, replay)
	if replayed.Code != http.StatusOK || posts != 1 || !strings.Contains(replayed.Body.String(), "\"outcome\":\"accepted\"") {
		t.Fatalf("replay status=%d posts=%d body=%s", replayed.Code, posts, replayed.Body.String())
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

func TestEvictionRouteReplaysRefusalAndRetryAfterWithoutSecondPost(t *testing.T) {
	posts := 0
	server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		switch r.URL.Path {
		case "/api/v1/namespaces/ns/pods/pod":
			writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "pod", "namespace": "ns", "uid": "uid", "resourceVersion": "1"}})
			return true
		case "/api/v1/namespaces/ns/pods/pod/eviction":
			posts++
			w.Header().Set("Retry-After", "7")
			writeKubeJSONWithStatus(w, http.StatusTooManyRequests, map[string]any{"kind": "Status", "apiVersion": "v1", "code": http.StatusTooManyRequests, "reason": "TooManyRequests", "message": "PDB", "details": map[string]any{"retryAfterSeconds": 7}})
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
		t.Fatalf("preview=%d body=%s", previewResponse.Code, previewResponse.Body.String())
	}
	requestID := "00000000-0000-4000-8000-000000000003"
	request := func() *http.Request {
		r := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pods/evictions", bytes.NewBufferString(`{"previewToken":"`+preview.Data.PreviewToken+`","requestId":"`+requestID+`"}`))
		r.Host = origin.Host
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin.String())
		r.Header.Set("X-Companion-CSRF", session.CSRFToken)
		r.AddCookie(cookie)
		return r
	}
	for attempt := 0; attempt < 2; attempt++ {
		result := httptest.NewRecorder()
		mux.ServeHTTP(result, request())
		if result.Code != http.StatusTooManyRequests || result.Header().Get("Retry-After") != "7" || !strings.Contains(result.Body.String(), "eviction_refused") {
			t.Fatalf("attempt=%d status=%d retry-after=%q body=%s", attempt, result.Code, result.Header().Get("Retry-After"), result.Body.String())
		}
	}
	if posts != 1 {
		t.Fatalf("POSTs=%d, want one", posts)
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

func TestEvictionPreviewRejectsMalformedQueriesAndUIDMismatchWithoutEviction(t *testing.T) {
	gets, posts := 0, 0
	server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		switch r.URL.Path {
		case "/api/v1/namespaces/ns/pods/pod":
			gets++
			writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "pod", "namespace": "ns", "uid": "actual", "resourceVersion": "1"}})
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
	cookie, _ := pairForTest(t, e, mux, origin)
	request := func(query string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/pods/eviction-preview?"+query, nil)
		r.Host = origin.Host
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	for name, query := range map[string]string{
		"invalid namespace": "context=ctx&namespace=BAD_NAME&name=pod&uid=actual",
		"missing uid":       "context=ctx&namespace=ns&name=pod",
		"extra parameter":   "context=ctx&namespace=ns&name=pod&uid=actual&extra=yes",
		"duplicate name":    "context=ctx&namespace=ns&name=pod&name=again&uid=actual",
	} {
		t.Run(name, func(t *testing.T) {
			result := request(query)
			if result.Code != http.StatusBadRequest || gets != 0 || posts != 0 {
				t.Fatalf("status=%d gets=%d posts=%d body=%s", result.Code, gets, posts, result.Body.String())
			}
		})
	}
	result := request("context=ctx&namespace=ns&name=pod&uid=replaced")
	if result.Code != http.StatusConflict || gets != 1 || posts != 0 || !strings.Contains(result.Body.String(), "stale_resource") {
		t.Fatalf("uid mismatch status=%d gets=%d posts=%d body=%s", result.Code, gets, posts, result.Body.String())
	}
}

func TestEvictionRouteStopsChangedUIDPhaseAndOwnerBeforeDispatch(t *testing.T) {
	baseline := func() map[string]any {
		return map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "pod", "namespace": "ns", "uid": "uid", "resourceVersion": "1", "ownerReferences": []any{map[string]any{"kind": "StatefulSet", "name": "owner-a", "uid": "owner-a", "controller": true}}}}
	}
	for name, change := range map[string]func(map[string]any){
		"UID":   func(pod map[string]any) { pod["metadata"].(map[string]any)["uid"] = "replacement" },
		"phase": func(pod map[string]any) { pod["status"] = map[string]any{"phase": "Succeeded"} },
		"owner": func(pod map[string]any) {
			pod["metadata"].(map[string]any)["ownerReferences"] = []any{map[string]any{"kind": "StatefulSet", "name": "owner-b", "uid": "owner-b", "controller": true}}
		},
	} {
		t.Run(name, func(t *testing.T) {
			gets, posts := 0, 0
			server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
				switch r.URL.Path {
				case "/api/v1/namespaces/ns/pods/pod":
					gets++
					pod := baseline()
					if gets > 1 {
						change(pod)
					}
					writeKubeJSON(w, pod)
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
			if previewResponse.Code != http.StatusOK || json.Unmarshal(previewResponse.Body.Bytes(), &preview) != nil || preview.Data.PreviewToken == "" {
				t.Fatalf("preview=%d body=%s", previewResponse.Code, previewResponse.Body.String())
			}
			action := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pods/evictions", bytes.NewBufferString(`{"previewToken":"`+preview.Data.PreviewToken+`","requestId":"00000000-0000-4000-8000-000000000004"}`))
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
		})
	}
}

func TestEvictionRouteKeepsPreviewContextWhenDesktopSelectionChanges(t *testing.T) {
	previewPosts := 0
	previewServer := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		switch r.URL.Path {
		case "/api/v1/namespaces/ns/pods/pod":
			writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "pod", "namespace": "ns", "uid": "uid", "resourceVersion": "1"}})
			return true
		case "/api/v1/namespaces/ns/pods/pod/eviction":
			previewPosts++
			w.WriteHeader(http.StatusCreated)
			return true
		}
		return false
	})
	defer previewServer.Close()
	desktopServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeKubeJSON(w, map[string]any{"gitVersion": "v1"})
	}))
	defer desktopServer.Close()
	e, mux, origin := resourceRouteEpoch(t, previewServer.URL)
	e.actions = newEvictionStore(e.service.now, e.service.entropy)
	e.registry.actions = e.actions
	extra := filepath.Join(t.TempDir(), "desktop-kubeconfig")
	config := clientcmdapi.NewConfig()
	config.CurrentContext = "desktop-other"
	config.Contexts["desktop-other"] = &clientcmdapi.Context{Cluster: "desktop-other", AuthInfo: "desktop-other"}
	config.Clusters["desktop-other"] = &clientcmdapi.Cluster{Server: desktopServer.URL}
	config.AuthInfos["desktop-other"] = &clientcmdapi.AuthInfo{Token: "desktop"}
	if err := os.MkdirAll(filepath.Dir(extra), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := clientcmd.WriteToFile(*config, extra); err != nil {
		t.Fatal(err)
	}
	e.registry.kubeClient.SetExtraKubeconfigPaths([]string{extra})
	cookie, session := pairForTest(t, e, mux, origin)
	previewRequest := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/pods/eviction-preview?context=ctx&namespace=ns&name=pod&uid=uid", nil)
	previewRequest.Host = origin.Host
	previewRequest.AddCookie(cookie)
	previewResponse := httptest.NewRecorder()
	mux.ServeHTTP(previewResponse, previewRequest)
	var preview struct {
		Data EvictionPreview `json:"data"`
	}
	if previewResponse.Code != http.StatusOK || json.Unmarshal(previewResponse.Body.Bytes(), &preview) != nil || preview.Data.PreviewToken == "" {
		t.Fatalf("preview=%d body=%s", previewResponse.Code, previewResponse.Body.String())
	}
	if err := e.registry.kubeClient.SwitchContext("desktop-other"); err != nil {
		t.Fatal(err)
	}
	action := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pods/evictions", bytes.NewBufferString(`{"previewToken":"`+preview.Data.PreviewToken+`","requestId":"00000000-0000-4000-8000-000000000006"}`))
	action.Host = origin.Host
	action.Header.Set("Content-Type", "application/json")
	action.Header.Set("Origin", origin.String())
	action.Header.Set("X-Companion-CSRF", session.CSRFToken)
	action.AddCookie(cookie)
	result := httptest.NewRecorder()
	mux.ServeHTTP(result, action)
	if result.Code != http.StatusOK || previewPosts != 1 || e.registry.kubeClient.GetCurrentContext() != "desktop-other" {
		t.Fatalf("status=%d previewPosts=%d desktop=%q", result.Code, previewPosts, e.registry.kubeClient.GetCurrentContext())
	}
}

package companion

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"kubikles/pkg/k8s"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

func TestCollectionEncodingPreservesPageAndContinuation(t *testing.T) {
	random := rand.New(rand.NewPCG(7, 42))
	kind := ResourceKind{Version: "v1", Resource: "pods", Kind: "Pod", Label: "Pods", Namespaced: true}
	phase := "Running"
	items := make([]ResourceSummary, k8s.CompanionPageSize)
	for i := range items {
		restarts := i % 4
		items[i] = ResourceSummary{
			Identity: ResourceIdentity{
				Context: "prod-eu", Version: "v1", Resource: "pods", Namespace: fmt.Sprintf("team-%02d", i%14),
				Name: fmt.Sprintf("api-%08x-%05x", random.Uint32(), random.Uint32()>>12),
				UID:  fmt.Sprintf("%016x%016x", random.Uint64(), random.Uint64()), ResourceVersion: fmt.Sprint(100000 + i),
			},
			Kind: kind, Status: &phase, CreatedAt: time.Unix(1700000000+random.Int64N(100000), 0).UTC(),
			Ready: &Readiness{Ready: 2, Total: 2}, Restarts: &restarts,
		}
	}
	data := map[string]any{"items": items, "continue": "next"}
	plain := httptest.NewRecorder()
	writeJSON(plain, context.Background(), http.StatusOK, map[string]any{"data": data})
	for _, accept := range []string{"", "br", "gzip;q=0, br", "gzip, deflate, br"} {
		r := httptest.NewRequest(http.MethodGet, "/companion/api/v1/resources", nil)
		r.Header.Set("Accept-Encoding", accept)
		w := httptest.NewRecorder()
		writeCollectionJSON(w, r, len(items), data)
		if w.Code != http.StatusOK || w.Header().Get("Vary") != "Accept-Encoding" || w.Header().Get("Content-Type") != plain.Header().Get("Content-Type") {
			t.Fatalf("unexpected response for %q: %d %v", accept, w.Code, w.Header())
		}
		got := w.Body.Bytes()
		if accept == "gzip, deflate, br" {
			if w.Header().Get("Content-Encoding") != "gzip" || len(got) >= plain.Body.Len() {
				t.Fatalf("expected a compressed page, got %d bytes, headers %v", len(got), w.Header())
			}
			t.Logf("%d pod summaries: plain %d bytes, gzip %d bytes", len(items), plain.Body.Len(), len(got))
			reader, err := gzip.NewReader(bytes.NewReader(got))
			if err != nil {
				t.Fatal(err)
			}
			got, err = io.ReadAll(reader)
			if err != nil {
				t.Fatal(err)
			}
			reader.Close()
		} else if w.Header().Get("Content-Encoding") != "" {
			t.Fatalf("unexpected encoding for %q", accept)
		}
		if !bytes.Equal(got, plain.Body.Bytes()) {
			t.Fatalf("page changed for %q", accept)
		}
	}
	r := httptest.NewRequest(http.MethodGet, "/companion/api/v1/resources", nil)
	r.Header.Set("Accept-Encoding", "gzip")
	small := httptest.NewRecorder()
	writeCollectionJSON(small, r, 1, map[string]any{"items": items[:1]})
	if small.Header().Get("Content-Encoding") != "" {
		t.Fatal("small collection was compressed")
	}
	ctx, cancel := context.WithCancel(r.Context())
	ctx = context.WithValue(ctx, sessionContextKey{}, &requestScope{ctx: ctx})
	stopped := &cancellationDeadlineWriter{ResponseRecorder: httptest.NewRecorder(), cancel: cancel}
	writeCollectionJSON(stopped, r.WithContext(ctx), len(items), data)
	cancel()
	if stopped.Body.Len() != 0 {
		t.Fatal("cancelled list wrote a body")
	}
}

func TestResourceRouteRevocationCancelsOnlyThatKubernetesRequest(t *testing.T) {
	started := make(chan struct{})
	cancelled := make(chan struct{})
	server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/api/v1/pods" {
			return false
		}
		close(started)
		<-r.Context().Done()
		close(cancelled)
		return true
	})
	defer server.Close()
	e, mux, origin := resourceRouteEpoch(t, server.URL)
	cookieA, sessionA := pairForTest(t, e, mux, origin)
	cookieB, _ := pairForTest(t, e, mux, origin)
	path := "/companion/api/v1/resources?context=ctx&group=&version=v1&resource=pods&namespace="
	request := func(cookie *http.Cookie) *http.Request {
		r := httptest.NewRequest(http.MethodGet, origin.String()+path, nil)
		r.Host = origin.Host
		r.AddCookie(cookie)
		return r
	}
	writerA := httptest.NewRecorder()
	doneA := make(chan struct{})
	go func() { mux.ServeHTTP(writerA, request(cookieA)); close(doneA) }()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("authenticated resource request never reached Kubernetes")
	}
	e.registry.revoke(sessionA.ID)
	select {
	case <-cancelled:
	case <-time.After(time.Second):
		t.Fatal("revocation did not cancel the resource request")
	}
	select {
	case <-doneA:
	case <-time.After(time.Second):
		t.Fatal("revoked resource handler did not return")
	}
	if writerA.Body.Len() != 0 {
		t.Fatalf("revoked resource request wrote late data: %q", writerA.Body.String())
	}
	writerB := httptest.NewRecorder()
	b := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/contexts", nil)
	b.Host = origin.Host
	b.AddCookie(cookieB)
	mux.ServeHTTP(writerB, b)
	if writerB.Code != http.StatusOK || !strings.Contains(writerB.Body.String(), `"ctx"`) {
		t.Fatalf("unrelated session after revoke = %d: %s", writerB.Code, writerB.Body.String())
	}
	revoked := httptest.NewRecorder()
	mux.ServeHTTP(revoked, request(cookieA))
	if revoked.Code != http.StatusUnauthorized || revoked.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("revoked session admission = %d headers=%v", revoked.Code, revoked.Header())
	}
	originDenied := httptest.NewRecorder()
	deniedRequest := request(cookieB)
	deniedRequest.Header.Set("Origin", "https://other.example")
	mux.ServeHTTP(originDenied, deniedRequest)
	if originDenied.Code != http.StatusForbidden || originDenied.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("cross-origin resource admission = %d headers=%v", originDenied.Code, originDenied.Header())
	}
}

func TestResourceRouteUsesSafeErrorsAndUIDChecks(t *testing.T) {
	var mu sync.Mutex
	mode := "success"
	server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/api/v1/pods" && r.URL.Path != "/api/v1/namespaces/ns/pods/pod" {
			return false
		}
		mu.Lock()
		current := mode
		mu.Unlock()
		if current == "success" && r.URL.Path == "/api/v1/pods" {
			writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "PodList", "items": []any{}})
			return true
		}
		if current == "detail" {
			writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "pod", "namespace": "ns", "uid": "actual", "resourceVersion": "1"}})
			return true
		}
		result, ok := map[string]struct {
			status int32
			reason metav1.StatusReason
		}{
			"forbidden":   {http.StatusForbidden, metav1.StatusReasonForbidden},
			"missing":     {http.StatusNotFound, metav1.StatusReasonNotFound},
			"expired":     {http.StatusConflict, metav1.StatusReasonConflict},
			"throttled":   {http.StatusTooManyRequests, metav1.StatusReasonTooManyRequests},
			"unavailable": {http.StatusServiceUnavailable, metav1.StatusReasonServiceUnavailable},
		}[current]
		if !ok {
			t.Errorf("unknown response mode %q", current)
			http.Error(w, "unknown mode", http.StatusInternalServerError)
			return true
		}
		writeKubeJSONWithStatus(w, int(result.status), metav1.Status{Status: metav1.StatusFailure, Reason: result.reason, Code: result.status, Message: "RAW-CLUSTER-SECRET"})
		return true
	})
	defer server.Close()
	e, mux, origin := resourceRouteEpoch(t, server.URL)
	cookie, _ := pairForTest(t, e, mux, origin)
	request := func(path string) *http.Request {
		r := httptest.NewRequest(http.MethodGet, origin.String()+path, nil)
		r.Host = origin.Host
		r.AddCookie(cookie)
		return r
	}
	resourcePath := "/companion/api/v1/resources?context=ctx&group=&version=v1&resource=pods&namespace="
	t.Run("empty list remains an empty array without continuation", func(t *testing.T) {
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, request(resourcePath))
		var body struct {
			Data struct {
				Items    []ResourceSummary `json:"items"`
				Continue *string           `json:"continue"`
			} `json:"data"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || response.Code != http.StatusOK || body.Data.Items == nil || len(body.Data.Items) != 0 || body.Data.Continue != nil {
			t.Fatalf("empty list response=%d items=%#v continue=%#v err=%v body=%s", response.Code, body.Data.Items, body.Data.Continue, err, response.Body.String())
		}
	})
	for current, expected := range map[string]struct {
		status int
		code   string
	}{
		"forbidden":   {http.StatusForbidden, "cluster_forbidden"},
		"missing":     {http.StatusNotFound, "resource_not_found"},
		"expired":     {http.StatusConflict, "pagination_expired"},
		"throttled":   {http.StatusTooManyRequests, "cluster_throttled"},
		"unavailable": {http.StatusServiceUnavailable, "cluster_unavailable"},
	} {
		t.Run(current, func(t *testing.T) {
			mu.Lock()
			mode = current
			mu.Unlock()
			response := httptest.NewRecorder()
			mux.ServeHTTP(response, request(resourcePath))
			if response.Code != expected.status || !strings.Contains(response.Body.String(), `"code":"`+expected.code+`"`) || strings.Contains(response.Body.String(), "RAW-CLUSTER-SECRET") || response.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("%s response = %d %s headers=%v", current, response.Code, response.Body.String(), response.Header())
			}
		})
	}
	mu.Lock()
	mode = "detail"
	mu.Unlock()
	detailPath := "/companion/api/v1/resource?context=ctx&group=&version=v1&resource=pods&namespace=ns&name=pod"
	for name, expected := range map[string]struct {
		suffix string
		want   int
	}{
		"missing UID is read-only": {"", http.StatusOK},
		"stale UID is rejected":    {"&uid=replaced", http.StatusConflict},
	} {
		t.Run(name, func(t *testing.T) {
			response := httptest.NewRecorder()
			mux.ServeHTTP(response, request(detailPath+expected.suffix))
			if response.Code != expected.want || (expected.want == http.StatusConflict && !strings.Contains(response.Body.String(), `"stale_resource"`)) {
				t.Fatalf("detail %s = %d: %s", name, response.Code, response.Body.String())
			}
		})
	}
}

func TestResourceRoutePreservesPageBoundariesAndRejectsUnallowlistedTargets(t *testing.T) {
	var podQueries []string
	server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/api/v1/pods" {
			return false
		}
		podQueries = append(podQueries, r.URL.Query().Encode())
		items := make([]any, 0, 200)
		if r.URL.Query().Get("continue") == "opaque-page" {
			items = append(items, map[string]any{"metadata": map[string]any{"name": "pod-201", "namespace": "ns", "uid": "201"}, "status": map[string]any{"phase": "Running"}})
			writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "PodList", "items": items})
			return true
		}
		for i := 1; i <= 200; i++ {
			items = append(items, map[string]any{"metadata": map[string]any{"name": fmt.Sprintf("pod-%d", i), "namespace": "ns", "uid": fmt.Sprintf("%d", i)}, "status": map[string]any{"phase": "Running"}})
		}
		writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "PodList", "metadata": map[string]any{"continue": "opaque-page"}, "items": items})
		return true
	})
	defer server.Close()
	e, mux, origin := resourceRouteEpoch(t, server.URL)
	cookie, _ := pairForTest(t, e, mux, origin)
	request := func(path string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, origin.String()+path, nil)
		r.Host = origin.Host
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	base := "/companion/api/v1/resources?context=ctx&group=&version=v1&resource=pods&namespace="
	for _, expected := range []struct {
		name         string
		path         string
		count        int
		continuation string
	}{
		{"first page", base, 200, "opaque-page"},
		{"second page", base + "&continue=opaque-page", 1, ""},
	} {
		t.Run(expected.name, func(t *testing.T) {
			response := request(expected.path)
			var body struct {
				Data struct {
					Items    []ResourceSummary `json:"items"`
					Continue string            `json:"continue"`
				} `json:"data"`
			}
			if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || response.Code != http.StatusOK || len(body.Data.Items) != expected.count || body.Data.Continue != expected.continuation {
				t.Fatalf("page response status=%d count=%d continue=%q err=%v body=%s", response.Code, len(body.Data.Items), body.Data.Continue, err, response.Body.String())
			}
		})
	}
	if len(podQueries) != 2 || !strings.Contains(podQueries[0], "limit=200") || strings.Contains(podQueries[0], "continue=") || !strings.Contains(podQueries[1], "limit=200") || !strings.Contains(podQueries[1], "continue=opaque-page") {
		t.Fatalf("pagination was changed before Kubernetes: %v", podQueries)
	}
	response := request("/companion/api/v1/resources?context=ctx&group=&version=v1&resource=services&namespace=")
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"unsupported_resource"`) || len(podQueries) != 2 {
		t.Fatalf("unallowlisted target response=%d body=%s pod calls=%v", response.Code, response.Body.String(), podQueries)
	}
}

func resourceRouteEpoch(t *testing.T, serverURL string) (*serviceEpoch, *http.ServeMux, *url.URL) {
	t.Helper()
	client := resourceRouteClient(t, serverURL)
	origin, err := parseAdvertisedOrigin("https://phone.example:8443")
	if err != nil {
		t.Fatal(err)
	}
	service := NewService(nil, client)
	e := &serviceEpoch{service: service, origin: origin, registry: newSessionRegistry(time.Now, service.entropy, client, context.Background())}
	mux := http.NewServeMux()
	e.registerRoutes(mux)
	return e, mux, origin
}

func resourceRouteClient(t *testing.T, serverURL string) *k8s.Client {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	path := filepath.Join(home, ".kube", "config")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	config := clientcmdapi.NewConfig()
	config.CurrentContext = "ctx"
	config.Contexts["ctx"] = &clientcmdapi.Context{Cluster: "cluster", AuthInfo: "user"}
	config.Clusters["cluster"] = &clientcmdapi.Cluster{Server: serverURL}
	config.AuthInfos["user"] = &clientcmdapi.AuthInfo{Token: "test"}
	if err := clientcmd.WriteToFile(*config, path); err != nil {
		t.Fatal(err)
	}
	client, err := k8s.NewClient()
	if err != nil {
		t.Fatal(err)
	}
	client.SetAPITimeout(5 * time.Second)
	return client
}

func newResourceKubeServer(t *testing.T, extra func(http.ResponseWriter, *http.Request) bool) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if extra(w, r) {
			return
		}
		switch r.URL.Path {
		case "/api":
			writeKubeJSON(w, metav1.APIVersions{Versions: []string{"v1"}})
		case "/apis":
			writeKubeJSON(w, metav1.APIGroupList{})
		case "/api/v1":
			writeKubeJSON(w, metav1.APIResourceList{GroupVersion: "v1", APIResources: []metav1.APIResource{{Name: "pods", Kind: "Pod", Namespaced: true, Verbs: metav1.Verbs{"get", "list"}}}})
		case "/apis/apiextensions.k8s.io/v1/customresourcedefinitions":
			writeKubeJSON(w, map[string]any{"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinitionList", "items": []any{}})
		default:
			t.Errorf("unexpected Kubernetes request %s", r.URL.String())
			http.NotFound(w, r)
		}
	}))
}

func writeKubeJSON(w http.ResponseWriter, value any) {
	writeKubeJSONWithStatus(w, http.StatusOK, value)
}

func writeKubeJSONWithStatus(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func TestKindWarningsAreStringsAndPartialDiscoveryStillReturnsPods(t *testing.T) {
	server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/apis/apiextensions.k8s.io/v1/customresourcedefinitions" {
			return false
		}
		http.Error(w, "forbidden", http.StatusForbidden)
		return true
	})
	defer server.Close()
	e, mux, origin := resourceRouteEpoch(t, server.URL)
	cookie, _ := pairForTest(t, e, mux, origin)
	request := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/kinds?context=ctx", nil)
	request.Host = origin.Host
	request.AddCookie(cookie)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	var result struct {
		Data struct {
			Kinds    []ResourceKind `json:"kinds"`
			Warnings []string       `json:"warnings"`
		} `json:"data"`
	}
	if response.Code != 200 {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		t.Fatalf("warnings are not displayable text: %v", err)
	}
	if len(result.Data.Warnings) != 1 || result.Data.Warnings[0] != "custom resource discovery is unavailable" {
		t.Fatalf("warnings: %v", result.Data.Warnings)
	}
	for _, kind := range result.Data.Kinds {
		if kind.Resource == "pods" {
			return
		}
	}
	t.Fatal("partial discovery lost pods")
}

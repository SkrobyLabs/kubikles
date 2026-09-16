package companion

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func testEpoch(t *testing.T) (*serviceEpoch, *http.ServeMux, *url.URL) {
	t.Helper()
	origin, err := parseAdvertisedOrigin("https://phone.example:8443")
	if err != nil {
		t.Fatal(err)
	}
	e := &serviceEpoch{service: NewService(fstest.MapFS{
		"companion/index.html": &fstest.MapFile{Data: []byte("shell")},
		"assets/app.js":        &fstest.MapFile{Data: []byte("asset")},
	}, nil), origin: origin, registry: newSessionRegistry(time.Now, rand.Reader, nil, context.Background())}
	mux := http.NewServeMux()
	e.registerRoutes(mux)
	return e, mux, origin
}

func TestAllowlistAndHeaders(t *testing.T) {
	_, mux, origin := testEpoch(t)
	for path, want := range map[string]int{
		"/companion/":             http.StatusOK,
		"/companion/resources":    http.StatusOK,
		"/assets/app.js":          http.StatusOK,
		"/":                       http.StatusNotFound,
		"/api/call":               http.StatusNotFound,
		"/ws":                     http.StatusNotFound,
		"/assets/app.js.map":      http.StatusNotFound,
		"/companion/api/v1/other": http.StatusNotFound,
	} {
		req := httptest.NewRequest(http.MethodGet, origin.String()+path, nil)
		req.Host = origin.Host
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != want {
			t.Errorf("%s status = %d, want %d", path, w.Code, want)
		}
		if w.Code != http.StatusNotFound {
			for key, value := range map[string]string{"Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": csp} {
				if w.Header().Get(key) != value {
					t.Errorf("%s %s = %q, want %q", path, key, w.Header().Get(key), value)
				}
			}
		}
	}
	req := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/session", nil)
	req.Host = origin.Host
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != http.StatusMethodNotAllowed || w.Header().Get("Allow") != http.MethodGet {
		t.Fatalf("wrong method = %d Allow=%q", w.Code, w.Header().Get("Allow"))
	}
}

func TestSessionProtection(t *testing.T) {
	e, mux, origin := testEpoch(t)
	cookie, session := pairForTest(t, e, mux, origin)
	request := func(method, path string, body string) *http.Request {
		req := httptest.NewRequest(method, origin.String()+path, strings.NewReader(body))
		req.Host = origin.Host
		req.AddCookie(cookie)
		return req
	}
	for _, mutate := range []func(*http.Request){
		func(r *http.Request) {},
		func(r *http.Request) { r.Header.Set("Origin", "https://other.example") },
		func(r *http.Request) {
			r.Header.Set("Origin", origin.String())
			r.Header.Set("X-Companion-CSRF", "wrong")
		},
	} {
		req := request(http.MethodPost, "/companion/api/v1/logout", `{}`)
		req.Header.Set("Content-Type", "application/json")
		mutate(req)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusForbidden {
			t.Errorf("protected logout = %d, want 403", w.Code)
		}
	}
	req := request(http.MethodGet, "/companion/api/v1/session", "")
	req.Header.Set("Origin", "https://other.example")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("cross-origin GET = %d, want 403", w.Code)
	}
	if session.CSRFToken == "" {
		t.Fatal("paired session lacks CSRF token")
	}
}

func pairForTest(t *testing.T, e *serviceEpoch, mux *http.ServeMux, origin *url.URL) (*http.Cookie, SessionInfo) {
	t.Helper()
	invitation, err := e.registry.createInvitation(origin)
	if err != nil {
		t.Fatal(err)
	}
	token := strings.TrimPrefix(invitation.URL, origin.String()+"/companion/#pair=")
	req := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pair", strings.NewReader(`{"invitation":"`+token+`"}`))
	req.Host = origin.Host
	req.Header.Set("Origin", origin.String())
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("pair = %d: %s", w.Code, w.Body.String())
	}
	var response struct {
		Data SessionInfo `json:"data"`
	}
	if err := json.NewDecoder(w.Body).Decode(&response); err != nil {
		t.Fatal(err)
	}
	return w.Result().Cookies()[0], response.Data
}

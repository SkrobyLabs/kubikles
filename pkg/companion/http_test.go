package companion

import (
	"bytes"
	"compress/gzip"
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
		"companion/index.html":         &fstest.MapFile{Data: []byte("shell")},
		"companion/preview/index.html": &fstest.MapFile{Data: []byte("preview")},
		"assets/app.js":                &fstest.MapFile{Data: []byte("asset")},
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
			wantCSP := csp
			if path == "/companion/" || path == "/companion/resources" {
				wantCSP = strings.Replace(csp, "frame-ancestors 'none'", "frame-ancestors 'self'", 1)
			}
			for key, value := range map[string]string{"Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": wantCSP} {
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

func TestPackagedBrowserAssets(t *testing.T) {
	// Mirror the Wails embed path and the gzip-only files left by compress-dist.sh.
	for _, tc := range []struct {
		name, contentType, body string
	}{
		{"companion-abc.js", "text/javascript; charset=utf-8", "export const companion = true"},
		{"vendor-react-def.js", "text/javascript; charset=utf-8", "export const shared = true"},
		{"companionPreview-abc.css", "text/css; charset=utf-8", ":root { color: blue; }"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e, mux, origin := testEpoch(t)
			var compressed bytes.Buffer
			writer := gzip.NewWriter(&compressed)
			if _, err := writer.Write([]byte(tc.body)); err != nil {
				t.Fatal(err)
			}
			if err := writer.Close(); err != nil {
				t.Fatal(err)
			}
			e.service.assets = fstest.MapFS{
				"frontend/dist/assets/" + tc.name + ".gz": &fstest.MapFile{Data: compressed.Bytes()},
			}
			req := httptest.NewRequest(http.MethodGet, origin.String()+"/assets/"+tc.name, nil)
			req.Header.Set("Accept-Encoding", "gzip")
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, req)
			if w.Code != http.StatusOK || w.Header().Get("Content-Encoding") != "gzip" ||
				w.Header().Get("Content-Type") != tc.contentType || w.Header().Get("X-Content-Type-Options") != "nosniff" ||
				!bytes.Equal(w.Body.Bytes(), compressed.Bytes()) {
				t.Fatalf("incorrect browser asset response: %d %v", w.Code, w.Header())
			}
		})
	}
}

func TestPreviewShellAndFraming(t *testing.T) {
	_, mux, origin := testEpoch(t)
	for _, tt := range []struct {
		path string
		body string
		csp  string
	}{
		{"/companion/preview/", "preview", csp},
		{"/companion/", "shell", strings.Replace(csp, "frame-ancestors 'none'", "frame-ancestors 'self'", 1)},
		{"/companion/resources", "shell", strings.Replace(csp, "frame-ancestors 'none'", "frame-ancestors 'self'", 1)},
		{"/assets/app.js", "asset", csp},
	} {
		t.Run(tt.path, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, origin.String()+tt.path, nil)
			req.Header.Set("Sec-Fetch-Site", "same-origin")
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, req)
			if w.Code != http.StatusOK || w.Body.String() != tt.body {
				t.Fatalf("response = %d %q, want 200 %q", w.Code, w.Body.String(), tt.body)
			}
			if got := w.Header().Get("Content-Security-Policy"); got != tt.csp {
				t.Errorf("CSP = %q, want %q", got, tt.csp)
			}
		})
	}

	req := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/preview", nil)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != http.StatusPermanentRedirect || w.Header().Get("Location") != "/companion/preview/" || w.Header().Get("Content-Security-Policy") != csp {
		t.Fatalf("preview redirect = %d, headers = %v", w.Code, w.Header())
	}
}

func TestPreviewRetainsRequestProtections(t *testing.T) {
	_, mux, origin := testEpoch(t)
	for _, route := range []string{"/companion/preview/", "/companion/"} {
		for _, tt := range []struct {
			name   string
			mutate func(*http.Request)
			status int
		}{
			{"wrong host", func(r *http.Request) { r.Host = "other.example:8443" }, http.StatusMisdirectedRequest},
			{"cross-site", func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") }, http.StatusForbidden},
			{"same-site", func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "same-site") }, http.StatusForbidden},
			{"post", func(r *http.Request) { r.Method = http.MethodPost }, http.StatusMethodNotAllowed},
			{"invalid range", func(r *http.Request) { r.Header.Set("Range", "bytes=100-200") }, http.StatusRequestedRangeNotSatisfiable},
		} {
			t.Run(route+tt.name, func(t *testing.T) {
				req := httptest.NewRequest(http.MethodGet, origin.String()+route, nil)
				tt.mutate(req)
				w := httptest.NewRecorder()
				mux.ServeHTTP(w, req)
				if w.Code != tt.status {
					t.Fatalf("status = %d, want %d", w.Code, tt.status)
				}
				if got := w.Header().Get("Content-Security-Policy"); got != csp {
					t.Errorf("CSP = %q, want %q", got, csp)
				}
			})
		}
	}
}

func TestPreviewDoesNotExtendStaticAllowlist(t *testing.T) {
	_, mux, origin := testEpoch(t)
	for _, route := range []string{"/companion/preview/index.html", "/companion/preview/app.js", "/companion/preview%2f", "/companion/api/v1/preview", "/assets/preview.js.map"} {
		t.Run(route, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, origin.String()+route, nil)
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, req)
			if w.Code != http.StatusNotFound {
				t.Fatalf("status = %d, want 404", w.Code)
			}
			if got := w.Header().Get("Content-Security-Policy"); got != csp {
				t.Errorf("CSP = %q, want %q", got, csp)
			}
		})
	}
}

func TestMissingShellRetainsStrictFramingPolicy(t *testing.T) {
	e, mux, origin := testEpoch(t)
	e.service.assets = fstest.MapFS{}
	for _, route := range []string{"/companion/", "/companion/preview/"} {
		req := httptest.NewRequest(http.MethodGet, origin.String()+route, nil)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusNotFound || w.Header().Get("Content-Security-Policy") != csp {
			t.Errorf("%s missing shell = %d, CSP = %q", route, w.Code, w.Header().Get("Content-Security-Policy"))
		}
	}
}

func TestPairingCookieSurvivesBrowserRestartAndRequiresAnActiveDesktopSession(t *testing.T) {
	e, mux, origin := testEpoch(t)
	now := time.Date(2026, 12, 25, 8, 0, 0, 0, time.UTC)
	e.registry.now = func() time.Time { return now }
	cookie, session := pairForTest(t, e, mux, origin)
	checkCookie := func(c *http.Cookie) {
		t.Helper()
		if c.Name != cookieName || c.Value == "" || c.Value != cookie.Value ||
			!c.Secure || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Path != "/" || c.Domain != "" {
			t.Fatal("session cookie lost its value or protection")
		}
		const lifetime = 400 * 24 * time.Hour
		if c.MaxAge != int(lifetime/time.Second) || !c.Expires.Equal(now.Add(lifetime)) {
			t.Fatalf("cookie lifetime = %d seconds, expires %s", c.MaxAge, c.Expires)
		}
	}
	checkCookie(cookie)
	probe := func() *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/session", nil)
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}

	// A new page has only the saved cookie. The QR code has long since expired.
	now = now.Add(24 * time.Hour)
	w := probe()
	var result struct{ Data SessionInfo }
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Data.ID != session.ID ||
		len(e.registry.listSessions()) != 1 || strings.Contains(w.Body.String(), cookie.Value) {
		t.Fatalf("failed to resume the original session, status %d", w.Code)
	}
	if len(w.Result().Cookies()) != 1 {
		t.Fatal("valid session check did not renew the browser cookie")
	}
	checkCookie(w.Result().Cookies()[0])

	e.registry.revoke(session.ID)
	w = probe()
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("revoked cookie received status %d", w.Code)
	}
	for _, c := range w.Result().Cookies() {
		if c.MaxAge >= 0 || c.Value != "" {
			t.Fatal("revoked cookie was renewed")
		}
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

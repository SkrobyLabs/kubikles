package companion

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

// TestTLSLifecycleValidation covers every validation branch that must leave an
// inert Service with no invitation or listener published.
func TestTLSLifecycleValidation(t *testing.T) {
	certificate, key := testCertificate(t)
	reserve, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := reserve.Addr().String()
	if err := reserve.Close(); err != nil {
		t.Fatal(err)
	}

	valid := Config{BindAddress: address, AdvertisedOrigin: "https://" + address, CertificatePath: certificate, PrivateKeyPath: key}
	for name, mutate := range map[string]func(*Config){
		"wrong hostname":   func(c *Config) { c.AdvertisedOrigin = "https://localhost:" + strconv.Itoa(portOf(t, address)) },
		"malformed origin": func(c *Config) { c.AdvertisedOrigin = "http://" + address + "/path" },
		"port mismatch":    func(c *Config) { c.AdvertisedOrigin = "https://127.0.0.1:9443" },
		"mismatched key":   func(c *Config) { _, c.PrivateKeyPath = testCertificate(t) },
	} {
		t.Run(name, func(t *testing.T) {
			service := NewService(fstest.MapFS{}, nil)
			config := valid
			mutate(&config)
			if err := service.Enable(context.Background(), config); err == nil {
				t.Fatal("invalid TLS configuration enabled")
			}
			if status := service.Status(); status.Enabled || status.BindAddress != "" || status.AdvertisedOrigin != "" {
				t.Fatalf("invalid enable published status: %+v", status)
			}
			if _, err := service.CreateInvitation(); err == nil {
				t.Fatal("invalid enable exposed invitation")
			}
		})
	}
	for name, validity := range map[string][2]time.Time{
		"expired certificate":       {time.Now().Add(-2 * time.Hour), time.Now().Add(-time.Hour)},
		"not yet valid certificate": {time.Now().Add(time.Hour), time.Now().Add(2 * time.Hour)},
	} {
		t.Run(name, func(t *testing.T) {
			cert, privateKey := testCertificateWithValidity(t, validity[0], validity[1])
			config := valid
			config.CertificatePath, config.PrivateKeyPath = cert, privateKey
			service := NewService(fstest.MapFS{}, nil)
			if err := service.Enable(context.Background(), config); err == nil {
				t.Fatal("invalid certificate enabled")
			}
			if service.Status().Enabled {
				t.Fatal("invalid certificate published service")
			}
		})
	}

	t.Run("occupied port", func(t *testing.T) {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		config := valid
		config.BindAddress = listener.Addr().String()
		config.AdvertisedOrigin = "https://" + config.BindAddress
		service := NewService(fstest.MapFS{}, nil)
		if err := service.Enable(context.Background(), config); err == nil {
			t.Fatal("occupied port enabled")
		}
		if service.Status().Enabled {
			t.Fatal("occupied bind published service")
		}
	})

	t.Run("forwarded host is ignored", func(t *testing.T) {
		origin, err := parseAdvertisedOrigin("https://phone.example:8443")
		if err != nil {
			t.Fatal(err)
		}
		e := &serviceEpoch{service: NewService(fstest.MapFS{}, nil), origin: origin, registry: newSessionRegistry(time.Now, rand.Reader, nil, context.Background())}
		mux := http.NewServeMux()
		e.registerRoutes(mux)
		req := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/", nil)
		req.Host = "attacker.example:8443"
		req.Header.Set("Forwarded", "host="+origin.Host)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusMisdirectedRequest {
			t.Fatalf("forwarded host status = %d", w.Code)
		}
	})

	t.Run("only TLS accepts requests", func(t *testing.T) {
		service := NewService(fstest.MapFS{"companion/index.html": &fstest.MapFile{Data: []byte("shell")}}, nil)
		if err := service.Enable(context.Background(), valid); err != nil {
			t.Fatal(err)
		}
		defer service.Disable(context.Background())
		plain, err := net.Dial("tcp", address)
		if err != nil {
			t.Fatal(err)
		}
		defer plain.Close()
		if _, err := plain.Write([]byte("GET /companion/ HTTP/1.1\r\nHost: " + address + "\r\n\r\n")); err != nil {
			t.Fatal(err)
		}
		_ = plain.SetReadDeadline(time.Now().Add(time.Second))
		response := make([]byte, 64)
		count, _ := plain.Read(response)
		if bytes.Contains(response[:count], []byte("200 OK")) {
			t.Fatalf("plain HTTP reached companion shell: %q", response[:count])
		}
	})
}

func TestHTTPValidationCoverage(t *testing.T) {
	e, mux, origin := testEpoch(t)
	for _, path := range []string{"/companion/api/v1/unknown", "/assets/", "/assets/.hidden", "/assets/dir/", "/assets/%2e%2e/app.js", "/assets/app.js.map", "/desktop/index.html"} {
		req := httptest.NewRequest(http.MethodGet, origin.String()+path, nil)
		req.Host = origin.Host
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusNotFound {
			t.Errorf("%s = %d, want 404", path, w.Code)
		}
	}
	for name, body := range map[string]string{
		"malformed": "{", "unknown": `{"invitation":"x","extra":true}`, "trailing": `{"invitation":"x"} {}`, "oversized": `{"invitation":"` + strings.Repeat("x", maxRequestBody) + `"}`,
	} {
		t.Run(name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pair", strings.NewReader(body))
			req.Host = origin.Host
			req.Header.Set("Origin", origin.String())
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, req)
			want := http.StatusBadRequest
			if name == "oversized" {
				want = http.StatusRequestEntityTooLarge
			}
			if w.Code != want {
				t.Fatalf("%s status = %d, want %d", name, w.Code, want)
			}
		})
	}
	req := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pair", strings.NewReader(`{}`))
	req.Host = origin.Host
	req.Header.Set("Origin", origin.String())
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("missing content type = %d", w.Code)
	}
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("unexpected CORS header %q", got)
	}
	_ = e
}

func TestInvitationCapacityAndSecretCoverage(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	origin, _ := parseAdvertisedOrigin("https://phone.example:8443")
	registry := newSessionRegistry(func() time.Time { return now }, rand.Reader, nil, context.Background())
	invite, err := registry.createInvitation(origin)
	if err != nil {
		t.Fatal(err)
	}
	token := strings.TrimPrefix(invite.URL, origin.String()+"/companion/#pair=")
	if registry.invitation == nil || strings.Contains(string(registry.invitation.hash[:]), token) {
		t.Fatal("invitation storage retained bearer token")
	}
	if _, _, err := registry.exchange("malformed", "", ""); !errors.Is(err, errInvitationUnavailable) {
		t.Fatalf("malformed invitation error = %v", err)
	}
	firstSession, firstCredential, err := registry.exchange(token, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if firstSession.initialContext != "" {
		t.Fatalf("nil client context = %q", firstSession.initialContext)
	}
	if _, _, err := registry.exchange(token, "", ""); !errors.Is(err, errInvitationUnavailable) {
		t.Fatalf("used invitation error = %v", err)
	}
	invite, _ = registry.createInvitation(origin)
	secondToken := strings.TrimPrefix(invite.URL, origin.String()+"/companion/#pair=")
	_, credential, err := registry.exchange(secondToken, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if credential == firstCredential {
		t.Fatal("independent sessions reused a bearer cookie")
	}
	if registry.byToken[sha256.Sum256([]byte(credential))] == nil {
		t.Fatal("session token is not indexed by its hash")
	}

	registry = newSessionRegistry(func() time.Time { return now }, rand.Reader, nil, context.Background())
	for i := 0; i < maxSessions; i++ {
		invite, _ = registry.createInvitation(origin)
		if _, _, err := registry.exchange(strings.TrimPrefix(invite.URL, origin.String()+"/companion/#pair="), "", ""); err != nil {
			t.Fatalf("session %d: %v", i, err)
		}
	}
	invite, _ = registry.createInvitation(origin)
	if _, _, err := registry.exchange(strings.TrimPrefix(invite.URL, origin.String()+"/companion/#pair="), "", ""); !errors.Is(err, errCapacity) {
		t.Fatalf("full registry error = %v", err)
	}
	if _, _, err := registry.exchange(strings.TrimPrefix(invite.URL, origin.String()+"/companion/#pair="), "", ""); !errors.Is(err, errCapacity) {
		t.Fatal("capacity rejection consumed usable invitation")
	}

	registry = newSessionRegistry(func() time.Time { return now }, errReader{}, nil, context.Background())
	if _, err := registry.createInvitation(origin); err == nil {
		t.Fatal("invitation entropy failure succeeded")
	}
	registry = newSessionRegistry(func() time.Time { return now }, rand.Reader, nil, context.Background())
	invite, _ = registry.createInvitation(origin)
	registry.entropy = errReader{}
	if _, _, err := registry.exchange(strings.TrimPrefix(invite.URL, origin.String()+"/companion/#pair="), "", ""); !errors.Is(err, errEntropy) {
		t.Fatalf("entropy error = %v", err)
	}
	registry.entropy = rand.Reader
	if _, _, err := registry.exchange(strings.TrimPrefix(invite.URL, origin.String()+"/companion/#pair="), "", ""); err != nil {
		t.Fatalf("entropy failure consumed invitation: %v", err)
	}
}

type errReader struct{}

func (errReader) Read([]byte) (int, error) { return 0, io.ErrUnexpectedEOF }

func TestProtectionLimiterAndSessionCoverage(t *testing.T) {
	e, mux, origin := testEpoch(t)
	cookie, session := pairForTest(t, e, mux, origin)
	request := func(method, path string) *http.Request {
		r := httptest.NewRequest(method, origin.String()+path, nil)
		r.Host = origin.Host
		r.AddCookie(cookie)
		return r
	}
	for _, originValue := range []string{"", "null", "https://other.example"} {
		r := request(http.MethodPost, "/companion/api/v1/logout")
		r.Header.Set("Origin", originValue)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Companion-CSRF", session.CSRFToken)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != http.StatusForbidden {
			t.Errorf("logout Origin %q = %d", originValue, w.Code)
		}
	}
	for _, site := range []string{"cross-site", "same-site"} {
		r := request(http.MethodGet, "/companion/api/v1/session")
		r.Header.Set("Sec-Fetch-Site", site)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != http.StatusForbidden {
			t.Errorf("fetch %s = %d", site, w.Code)
		}
	}
	r := request(http.MethodGet, "/companion/api/v1/session")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), cookie.Value) {
		t.Fatalf("session response = %d %q", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), session.CSRFToken) {
		t.Fatal("matching session response omitted its CSRF")
	}
	for name, mutate := range map[string]func(*http.Request){
		"missing cookie":   func(r *http.Request) { r.Header.Del("Cookie") },
		"duplicate cookie": func(r *http.Request) { r.Header.Set("Cookie", cookieName+"="+cookie.Value+"; "+cookieName+"=other") },
		"revoked cookie":   func(r *http.Request) { e.registry.revoke(session.ID) },
	} {
		t.Run(name, func(t *testing.T) {
			if name == "revoked cookie" {
				cookie, session = pairForTest(t, e, mux, origin)
			}
			r := request(http.MethodGet, "/companion/api/v1/session")
			mutate(r)
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, r)
			if w.Code != http.StatusUnauthorized {
				t.Fatalf("%s = %d", name, w.Code)
			}
		})
	}
	pairedCookie, _ := pairForTest(t, e, mux, origin)
	invite, err := e.registry.createInvitation(origin)
	if err != nil {
		t.Fatal(err)
	}
	pair := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pair", strings.NewReader(`{"invitation":"`+strings.TrimPrefix(invite.URL, origin.String()+"/companion/#pair=")+`"}`))
	pair.Host = origin.Host
	pair.Header.Set("Origin", origin.String())
	pair.Header.Set("Content-Type", "application/json")
	pair.AddCookie(pairedCookie)
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, pair)
	if w.Code != http.StatusConflict || e.registry.invitation == nil {
		t.Fatalf("already-paired status=%d invitation=%v", w.Code, e.registry.invitation)
	}

	for attempt := 0; attempt < 11; attempt++ {
		req := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pair", strings.NewReader(`{`))
		req.Host = origin.Host
		req.RemoteAddr = "198.51.100.1:1234"
		req.Header.Set("Origin", origin.String())
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Forwarded-For", "203.0.113."+strconv.Itoa(attempt))
		w = httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if attempt < 10 && w.Code != http.StatusBadRequest {
			t.Fatalf("attempt %d = %d", attempt, w.Code)
		}
	}
	if w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") != "60" {
		t.Fatalf("spoofed pair limiter = %d retry=%q", w.Code, w.Header().Get("Retry-After"))
	}

	limiter := newSessionRegistry(time.Now, rand.Reader, nil, context.Background())
	for i := 0; i < 10; i++ {
		if err := limiter.admitPair("10.0.0.1:1234"); err != nil {
			t.Fatal(err)
		}
	}
	if err := limiter.admitPair("10.0.0.1:2345"); !errors.Is(err, errRateLimit) {
		t.Fatalf("limiter error = %v", err)
	}
	for i := 0; i < 1024; i++ {
		host := net.JoinHostPort("192.0.2."+strconv.Itoa(i%250+1), "1")
		if err := limiter.admitPair(host); err != nil && !errors.Is(err, errCapacity) {
			t.Fatal(err)
		}
	}
	if len(limiter.limits) > 1024 {
		t.Fatalf("limiter grew to %d entries", len(limiter.limits))
	}
}

func TestAdmissionLifecycleCoverage(t *testing.T) {
	origin, _ := parseAdvertisedOrigin("https://phone.example:8443")
	registry := newSessionRegistry(time.Now, rand.Reader, nil, context.Background())
	pair := func(label string) (*companionSession, string) {
		invite, _ := registry.createInvitation(origin)
		s, token, err := registry.exchange(strings.TrimPrefix(invite.URL, origin.String()+"/companion/#pair="), label, "browser")
		if err != nil {
			t.Fatal(err)
		}
		return s, token
	}
	a, _ := pair("A")
	b, bToken := pair("B")
	if got := len(registry.listSessions()); got != 2 {
		t.Fatalf("disconnected sessions listed = %d", got)
	}
	previous := registry.sessionInfo(b).LastSeen
	time.Sleep(time.Millisecond)
	registry.authenticate(bToken)
	if !registry.sessionInfo(b).LastSeen.After(previous) {
		t.Fatal("authenticated activity did not update last seen")
	}
	ctx, stop := mergeContexts(context.Background(), a.ctx)
	defer stop()
	scope := &requestScope{session: a, ctx: ctx, registry: registry}
	ctx = context.WithValue(context.WithValue(ctx, sessionContextKey{}, scope), registryContextKey{}, registry)
	var releases []func()
	for i := 0; i < maxStreams; i++ {
		release, err := acquireStream(ctx)
		if err != nil {
			t.Fatal(err)
		}
		releases = append(releases, release)
	}
	if _, err := acquireStream(ctx); !errors.Is(err, errCapacity) {
		t.Fatalf("fifth stream = %v", err)
	}
	releases[0]()
	releases[0]()
	if release, err := acquireStream(ctx); err != nil {
		t.Fatalf("released stream did not free capacity: %v", err)
	} else {
		release()
	}
	blocked := make(chan struct{})
	done := make(chan struct{})
	go func() { <-ctx.Done(); close(blocked); close(done) }()
	registry.revoke(a.id)
	select {
	case <-blocked:
	case <-time.After(time.Second):
		t.Fatal("revocation did not cancel A")
	}
	select {
	case <-b.ctx.Done():
		t.Fatal("revocation cancelled B")
	default:
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("blocked handler leaked")
	}
}

func TestLogoutAndDisableCoverage(t *testing.T) {
	e, mux, origin := testEpoch(t)
	cookieA, sessionA := pairForTest(t, e, mux, origin)
	cookieB, _ := pairForTest(t, e, mux, origin)
	bad := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/logout", strings.NewReader(`{}`))
	bad.Host = origin.Host
	bad.AddCookie(cookieA)
	bad.Header.Set("Origin", origin.String())
	bad.Header.Set("Content-Type", "application/json")
	bad.Header.Set("X-Companion-CSRF", "bad")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, bad)
	if w.Code != http.StatusForbidden {
		t.Fatalf("invalid csrf logout = %d", w.Code)
	}
	good := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/logout", strings.NewReader(`{}`))
	good.Host = origin.Host
	good.AddCookie(cookieA)
	good.Header.Set("Origin", origin.String())
	good.Header.Set("Content-Type", "application/json")
	good.Header.Set("X-Companion-CSRF", sessionA.CSRFToken)
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, good)
	if w.Code != http.StatusNoContent || len(w.Result().Cookies()) == 0 || w.Result().Cookies()[0].MaxAge >= 0 {
		t.Fatalf("logout did not clear cookie: %d %#v", w.Code, w.Result().Cookies())
	}
	probe := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/session", nil)
	probe.Host = origin.Host
	probe.AddCookie(cookieB)
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, probe)
	if w.Code != http.StatusOK {
		t.Fatalf("B after logout = %d", w.Code)
	}

	_ = e
}

func TestEventDisconnectKeepsSession(t *testing.T) {
	e, mux, origin := testEpoch(t)
	cookie, session := pairForTest(t, e, mux, origin)
	ctx, cancel := context.WithCancel(context.Background())
	req := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/events", nil).WithContext(ctx)
	req.Host = origin.Host
	req.AddCookie(cookie)
	w := &eventRecorder{ResponseRecorder: httptest.NewRecorder(), flushed: make(chan struct{})}
	done := make(chan struct{})
	go func() { mux.ServeHTTP(w, req); close(done) }()
	select {
	case <-w.flushed:
	case <-time.After(time.Second):
		t.Fatal("event stream did not start")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("disconnect did not end stream")
	}
	if got := len(e.registry.listSessions()); got != 1 || e.registry.listSessions()[0].ID != session.ID {
		t.Fatalf("disconnect revoked session: %#v", e.registry.listSessions())
	}
	if strings.Contains(w.Body.String(), "data:") {
		t.Fatalf("SEC event stream emitted desktop event: %q", w.Body.String())
	}
}

func TestDisableEpochCoverage(t *testing.T) {
	certificate, key := testCertificate(t)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	config := Config{BindAddress: address, AdvertisedOrigin: "https://" + address, CertificatePath: certificate, PrivateKeyPath: key}
	service := NewService(fstest.MapFS{"companion/index.html": &fstest.MapFile{Data: []byte("shell")}}, nil)
	if err := service.Enable(context.Background(), config); err != nil {
		t.Fatal(err)
	}
	first := service.active
	invitation, err := service.CreateInvitation()
	if err != nil {
		t.Fatal(err)
	}
	token := strings.TrimPrefix(invitation.URL, "https://"+address+"/companion/#pair=")
	_, credential, err := first.registry.exchange(token, "A", "browser")
	if err != nil {
		t.Fatal(err)
	}
	stalled, err := net.Dial("tcp", address)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if err := service.Disable(context.Background()); err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(start); elapsed > shutdownDeadline {
		t.Fatalf("disable took %s", elapsed)
	}
	_ = stalled.Close()
	if service.Status().Enabled || first.registry.invitation != nil || len(first.registry.listSessions()) != 0 {
		t.Fatal("disable retained active epoch state")
	}
	if err := service.Disable(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := service.Enable(context.Background(), config); err != nil {
		t.Fatal(err)
	}
	defer service.Disable(context.Background())
	client := &http.Client{Transport: &http.Transport{TLSClientConfig: insecureTestTLSConfig()}}
	req, err := http.NewRequest(http.MethodGet, "https://"+address+"/companion/api/v1/session", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.AddCookie(&http.Cookie{Name: cookieName, Value: credential})
	response, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("old credential after re-enable = %d", response.StatusCode)
	}
	if err := service.RevokeSession("absent"); err != nil {
		t.Fatal(err)
	}
	parent, cancel := context.WithCancel(context.Background())
	if err := service.Disable(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := service.Enable(parent, config); err != nil {
		t.Fatal(err)
	}
	cancel()
	deadline := time.Now().Add(time.Second)
	for service.Status().Enabled && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if service.Status().Enabled {
		t.Fatal("Enable parent cancellation left epoch active")
	}
}

func portOf(t *testing.T, address string) int {
	t.Helper()
	_, port, err := net.SplitHostPort(address)
	if err != nil {
		t.Fatal(err)
	}
	number, err := strconv.Atoi(port)
	if err != nil {
		t.Fatal(err)
	}
	return number
}

func insecureTestTLSConfig() *tls.Config { return &tls.Config{InsecureSkipVerify: true} }

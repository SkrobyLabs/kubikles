package companion

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"kubikles/pkg/k8s"
)

func TestPairCapturesInjectedClientContextAtExchange(t *testing.T) {
	client := testContextClient(t)
	if got := client.GetCurrentContext(); got != "before" {
		t.Fatalf("initial desktop context = %q", got)
	}
	origin, _ := parseAdvertisedOrigin("https://phone.example:8443")
	e := &serviceEpoch{service: NewService(fstest.MapFS{}, client), origin: origin, registry: newSessionRegistry(time.Now, rand.Reader, client, context.Background())}
	mux := http.NewServeMux()
	e.registerRoutes(mux)
	invitation, err := e.registry.createInvitation(origin)
	if err != nil {
		t.Fatal(err)
	}
	if err := client.SwitchContext("during"); err != nil {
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
	body := w.Body.String()
	var paired struct {
		Data SessionInfo `json:"data"`
	}
	if err := json.NewDecoder(strings.NewReader(body)).Decode(&paired); err != nil {
		t.Fatal(err)
	}
	cookie := w.Result().Cookies()[0]
	if paired.Data.InitialContext != "during" {
		t.Fatalf("pair captured context %q, want exchange-time context", paired.Data.InitialContext)
	}
	if strings.Contains(body, token) || strings.Contains(body, cookie.Value) {
		t.Fatal("pair response exposed invitation or bearer credential")
	}
	if err := client.SwitchContext("after"); err != nil {
		t.Fatal(err)
	}
	probe := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/session", nil)
	probe.Host = origin.Host
	probe.AddCookie(cookie)
	probeResult := httptest.NewRecorder()
	mux.ServeHTTP(probeResult, probe)
	if probeResult.Code != http.StatusOK || !strings.Contains(probeResult.Body.String(), `"initialContext":"during"`) {
		t.Fatalf("session context changed after pairing: %d %s", probeResult.Code, probeResult.Body.String())
	}
}

func TestSeventeenthPairReturnsTypedCapacityOverHTTP(t *testing.T) {
	e, mux, origin := testEpoch(t)
	for i := 0; i <= maxSessions; i++ {
		invitation, err := e.registry.createInvitation(origin)
		if err != nil {
			t.Fatal(err)
		}
		token := strings.TrimPrefix(invitation.URL, origin.String()+"/companion/#pair=")
		req := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pair", strings.NewReader(`{"invitation":"`+token+`"}`))
		req.Host = origin.Host
		req.RemoteAddr = fmt.Sprintf("192.0.2.%d:443", i+1)
		req.Header.Set("Origin", origin.String())
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if i < maxSessions {
			if w.Code != http.StatusOK {
				t.Fatalf("pair %d = %d: %s", i+1, w.Code, w.Body.String())
			}
			continue
		}
		body := w.Body.String()
		var result struct {
			Error APIError `json:"error"`
		}
		if err := json.NewDecoder(strings.NewReader(body)).Decode(&result); err != nil {
			t.Fatal(err)
		}
		if w.Code != http.StatusTooManyRequests || result.Error.Code != "capacity" || !result.Error.Retryable {
			t.Fatalf("seventeenth pair = %d %#v", w.Code, result.Error)
		}
		if strings.Contains(body, token) || e.registry.invitation == nil {
			t.Fatal("capacity response exposed or consumed invitation")
		}
	}
}

func TestProtectedHTTPAdmissionRevokeRace(t *testing.T) {
	e, mux, origin := testEpoch(t)
	cookieA, sessionA := pairForTest(t, e, mux, origin)
	cookieB, _ := pairForTest(t, e, mux, origin)
	started := make(chan string, 2)
	cancelled := make(chan bool, 1)
	mux.Handle("/companion/api/v1/test-block", e.authenticated(http.MethodGet, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		scope := sessionFromContext(r.Context())
		if scope.ID() != sessionA.ID {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		release, err := acquireStream(r.Context())
		if err != nil {
			t.Errorf("A admission failed before revoke: %v", err)
			return
		}
		defer release()
		started <- scope.ID()
		<-r.Context().Done()
		_, err = acquireStream(r.Context())
		writeJSON(w, r.Context(), http.StatusOK, map[string]string{"data": "must-not-write"})
		cancelled <- err != nil && w.(*httptest.ResponseRecorder).Body.Len() == 0
	})))
	request := func(cookie *http.Cookie) *http.Request {
		r := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/test-block", nil)
		r.Host = origin.Host
		r.AddCookie(cookie)
		return r
	}
	aWriter := httptest.NewRecorder()
	doneA := make(chan struct{})
	go func() { mux.ServeHTTP(aWriter, request(cookieA)); close(doneA) }()
	select {
	case id := <-started:
		if id != sessionA.ID {
			t.Fatalf("blocked A scope = %q", id)
		}
	case <-time.After(time.Second):
		t.Fatal("A protected handler was not admitted")
	}
	bWriter := httptest.NewRecorder()
	doneB := make(chan struct{})
	go func() { mux.ServeHTTP(bWriter, request(cookieB)); close(doneB) }()
	e.registry.revoke(sessionA.ID)
	select {
	case <-doneA:
	case <-time.After(time.Second):
		t.Fatal("revoked A handler did not end")
	}
	if ok := <-cancelled; !ok {
		t.Fatal("revoked A admitted a new stream or wrote output")
	}
	select {
	case <-doneB:
	case <-time.After(time.Second):
		t.Fatal("B handler did not complete")
	}
	if bWriter.Code != http.StatusNoContent {
		t.Fatalf("B request after A revoke = %d", bWriter.Code)
	}
	newA := httptest.NewRecorder()
	mux.ServeHTTP(newA, request(cookieA))
	if newA.Code != http.StatusUnauthorized {
		t.Fatalf("new A work after revoke = %d", newA.Code)
	}
}

func TestRevocationDeadlineUnblocksWriter(t *testing.T) {
	origin, _ := parseAdvertisedOrigin("https://phone.example:8443")
	registry := newSessionRegistry(time.Now, rand.Reader, nil, context.Background())
	invitation, _ := registry.createInvitation(origin)
	session, _, err := registry.exchange(strings.TrimPrefix(invitation.URL, origin.String()+"/companion/#pair="), "A", "")
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := mergeContexts(context.Background(), session.ctx)
	defer stop()
	scope := &requestScope{session: session, ctx: ctx, registry: registry}
	ctx = context.WithValue(context.WithValue(ctx, sessionContextKey{}, scope), registryContextKey{}, registry)
	writer := newDeadlineInterruptWriter()
	done := make(chan struct{})
	go func() { writeJSON(writer, ctx, http.StatusOK, map[string]string{"data": "protected"}); close(done) }()
	select {
	case <-writer.writeStarted:
	case <-time.After(time.Second):
		t.Fatal("writer did not block")
	}
	registry.revoke(session.id)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("deadline did not interrupt blocked writer")
	}
	if writer.Body.Len() != 0 {
		t.Fatalf("blocked writer emitted data: %q", writer.Body.String())
	}
}

type deadlineInterruptWriter struct {
	*httptest.ResponseRecorder
	writeStarted chan struct{}
	interrupted  chan struct{}
	startOnce    sync.Once
	stopOnce     sync.Once
}

func newDeadlineInterruptWriter() *deadlineInterruptWriter {
	return &deadlineInterruptWriter{ResponseRecorder: httptest.NewRecorder(), writeStarted: make(chan struct{}), interrupted: make(chan struct{})}
}

func (w *deadlineInterruptWriter) SetWriteDeadline(deadline time.Time) error {
	if deadline.Before(time.Now().Add(time.Second)) {
		w.stopOnce.Do(func() { close(w.interrupted) })
	}
	return nil
}

func (w *deadlineInterruptWriter) Write([]byte) (int, error) {
	w.startOnce.Do(func() { close(w.writeStarted) })
	<-w.interrupted
	return 0, context.DeadlineExceeded
}

func TestDisableCancelsTwoAttachedHTTPRequests(t *testing.T) {
	certificate, key := testCertificate(t)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	service := NewService(fstest.MapFS{"companion/index.html": &fstest.MapFile{Data: []byte("shell")}}, nil)
	config := Config{BindAddress: address, AdvertisedOrigin: "https://" + address, CertificatePath: certificate, PrivateKeyPath: key}
	if err := service.Enable(context.Background(), config); err != nil {
		t.Fatal(err)
	}
	defer service.Disable(context.Background())
	e := service.active
	mux := e.server.Handler.(*http.ServeMux)
	cookieA, sessionA := pairForTest(t, e, mux, e.origin)
	cookieB, sessionB := pairForTest(t, e, mux, e.origin)
	invitation, err := service.CreateInvitation()
	if err != nil {
		t.Fatal(err)
	}
	started := make(chan string, 2)
	cancelled := make(chan string, 2)
	mux.Handle("/companion/api/v1/disable-block", e.authenticated(http.MethodGet, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		scope := sessionFromContext(r.Context())
		started <- scope.ID()
		<-r.Context().Done()
		cancelled <- scope.ID()
	})))
	serve := func(cookie *http.Cookie) chan struct{} {
		done := make(chan struct{})
		go func() {
			req := httptest.NewRequest(http.MethodGet, e.origin.String()+"/companion/api/v1/disable-block", nil)
			req.Host = e.origin.Host
			req.AddCookie(cookie)
			mux.ServeHTTP(httptest.NewRecorder(), req)
			close(done)
		}()
		return done
	}
	doneA, doneB := serve(cookieA), serve(cookieB)
	waitForIDs(t, started, sessionA.ID, sessionB.ID)
	start := time.Now()
	if err := service.Disable(context.Background()); err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(start); elapsed > shutdownDeadline {
		t.Fatalf("Disable took %s", elapsed)
	}
	waitForIDs(t, cancelled, sessionA.ID, sessionB.ID)
	for _, done := range []chan struct{}{doneA, doneB} {
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Fatal("blocked HTTP handler leaked")
		}
	}
	if service.Status().Enabled || e.registry.invitation != nil || len(e.registry.listSessions()) != 0 || invitation.URL == "" {
		t.Fatal("Disable retained invitation or sessions")
	}
}

func testContextClient(t *testing.T) *k8s.Client {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	configDir := filepath.Join(home, ".kube")
	if err := os.MkdirAll(configDir, 0o700); err != nil {
		t.Fatal(err)
	}
	config := `apiVersion: v1
kind: Config
clusters:
- name: test
  cluster:
    server: https://127.0.0.1:1
    insecure-skip-tls-verify: true
users:
- name: test
  user:
    token: test
contexts:
- name: before
  context:
    cluster: test
    user: test
- name: during
  context:
    cluster: test
    user: test
- name: after
  context:
    cluster: test
    user: test
current-context: before
`
	if err := os.WriteFile(filepath.Join(configDir, "config"), []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	client, err := k8s.NewClient()
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func waitForIDs(t *testing.T, values <-chan string, first, second string) {
	t.Helper()
	seen := map[string]bool{}
	for range 2 {
		select {
		case id := <-values:
			seen[id] = true
		case <-time.After(time.Second):
			t.Fatalf("missing attached session cancellation; saw %#v", seen)
		}
	}
	if !seen[first] || !seen[second] {
		t.Fatalf("unexpected session IDs %#v", seen)
	}
}

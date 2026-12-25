package companion

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"
)

func TestEventsAndLogout(t *testing.T) {
	e, mux, origin := testEpoch(t)
	cookieA, sessionA := pairForTest(t, e, mux, origin)
	cookieB, _ := pairForTest(t, e, mux, origin)
	req := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/events", nil)
	req.Host = origin.Host
	req.AddCookie(cookieA)
	w := &eventRecorder{ResponseRecorder: httptest.NewRecorder(), flushed: make(chan struct{})}
	done := make(chan struct{})
	go func() {
		mux.ServeHTTP(w, req)
		close(done)
	}()
	select {
	case <-w.flushed:
	case <-done:
		t.Fatalf("event handler ended before initial frame: status=%d body=%q", w.Code, w.Body.String())
	case <-time.After(time.Second):
		t.Fatal("event stream did not write its initial frame")
	}
	e.registry.revoke(sessionA.ID)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("event stream did not close on revocation")
	}
	probe := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/session", nil)
	probe.Host = origin.Host
	probe.AddCookie(cookieB)
	probeResult := httptest.NewRecorder()
	mux.ServeHTTP(probeResult, probe)
	if probeResult.Code != http.StatusOK {
		t.Fatalf("B session probe = %d", probeResult.Code)
	}
}

type eventRecorder struct {
	*httptest.ResponseRecorder
	once    sync.Once
	flushed chan struct{}
}

func (w *eventRecorder) Flush() {
	w.ResponseRecorder.Flush()
	w.once.Do(func() { close(w.flushed) })
}

func (w *eventRecorder) SetWriteDeadline(time.Time) error { return nil }

func TestStatusTracksFirstAndLastAuthenticatedEventStreams(t *testing.T) {
	e, mux, origin := testEpoch(t)
	e.service.active = e
	changes := make(chan bool, 4)
	e.service.OnStatusChanged(func() { changes <- e.service.Status().Connected })
	check := func(want bool) {
		t.Helper()
		select {
		case got := <-changes:
			if got != want {
				t.Fatalf("connected = %t, want %t", got, want)
			}
		case <-time.After(time.Second):
			t.Fatalf("no notification for connected = %t", want)
		}
	}
	cookie, session := pairForTest(t, e, mux, origin)
	if e.service.Status().Connected {
		t.Fatal("an idle pairing counted as a connection")
	}
	open := func() (context.CancelFunc, <-chan struct{}) {
		t.Helper()
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(cancel)
		req := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/events", nil).WithContext(ctx)
		req.AddCookie(cookie)
		w := &eventRecorder{ResponseRecorder: httptest.NewRecorder(), flushed: make(chan struct{})}
		done := make(chan struct{})
		go func() { mux.ServeHTTP(w, req); close(done) }()
		select {
		case <-w.flushed:
		case <-time.After(time.Second):
			t.Fatal("stream never opened")
		}
		return cancel, done
	}
	_, first := open()
	check(true)
	closeTab, second := open()
	closeTab()
	select {
	case <-second:
	case <-time.After(time.Second):
		t.Fatal("closed tab still connected")
	}
	if !e.service.Status().Connected || len(changes) != 0 {
		t.Fatal("another tab affected the connected indicator")
	}
	if err := e.registry.revoke(session.ID); err != nil {
		t.Fatal(err)
	}
	check(false)
	select {
	case <-first:
	case <-time.After(time.Second):
		t.Fatal("revoked stream still connected")
	}
}

func TestEventsAndLogoutTLS(t *testing.T) {
	server := httptest.NewUnstartedServer(nil)
	defer server.Close()
	origin, err := parseAdvertisedOrigin("https://" + server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	e := &serviceEpoch{service: NewService(fstest.MapFS{}, nil), origin: origin, registry: newSessionRegistry(time.Now, rand.Reader, nil, context.Background())}
	mux := http.NewServeMux()
	e.registerRoutes(mux)
	server.Config.Handler = mux
	server.StartTLS()
	newClient := func() *http.Client {
		jar, jarErr := cookiejar.New(nil)
		if jarErr != nil {
			t.Fatal(jarErr)
		}
		base := server.Client()
		return &http.Client{Transport: base.Transport, Jar: jar}
	}
	pair := func(client *http.Client) SessionInfo {
		invite, inviteErr := e.registry.createInvitation(origin)
		if inviteErr != nil {
			t.Fatal(inviteErr)
		}
		payload := []byte(`{"invitation":"` + strings.TrimPrefix(invite.URL, origin.String()+"/companion/#pair=") + `"}`)
		req, reqErr := http.NewRequest(http.MethodPost, server.URL+"/companion/api/v1/pair", bytes.NewReader(payload))
		if reqErr != nil {
			t.Fatal(reqErr)
		}
		req.Header.Set("Origin", origin.String())
		req.Header.Set("Content-Type", "application/json")
		resp, doErr := client.Do(req)
		if doErr != nil {
			t.Fatal(doErr)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("pair status = %d", resp.StatusCode)
		}
		var body struct {
			Data SessionInfo `json:"data"`
		}
		if decodeErr := json.NewDecoder(resp.Body).Decode(&body); decodeErr != nil {
			t.Fatal(decodeErr)
		}
		return body.Data
	}
	clientA, clientB := newClient(), newClient()
	sessionA := pair(clientA)
	_ = pair(clientB)
	stream, err := clientA.Get(server.URL + "/companion/api/v1/events")
	if err != nil {
		t.Fatal(err)
	}
	initial := make([]byte, len(": connected\n\n"))
	if _, err := io.ReadFull(stream.Body, initial); err != nil {
		t.Fatal(err)
	}
	e.registry.revoke(sessionA.ID)
	remaining, readErr := io.ReadAll(stream.Body)
	if len(remaining) != 0 {
		t.Fatalf("revoked event stream received a new frame: %q", remaining)
	}
	if readErr != nil {
		// A forced write deadline may terminate the TLS transport before it can
		// send a clean HTTP EOF. The security boundary is prompt interruption
		// with no further application frame, not a particular TLS close signal.
		t.Logf("revoked event stream ended with transport error: %v", readErr)
	}
	stream.Body.Close()
	probe, err := clientB.Get(server.URL + "/companion/api/v1/session")
	if err != nil {
		t.Fatal(err)
	}
	defer probe.Body.Close()
	if probe.StatusCode != http.StatusOK {
		t.Fatalf("B TLS session probe = %d", probe.StatusCode)
	}
}

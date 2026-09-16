package companion

import (
	"context"
	"crypto/rand"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"
)

// TestPairUsesApprovedInvitationPayload preserves the FND Appendix A3 wire
// contract: pairing accepts the invitation fragment as the invitation member.
func TestPairUsesApprovedInvitationPayload(t *testing.T) {
	origin, _ := parseAdvertisedOrigin("https://phone.example:8443")
	e := &serviceEpoch{service: NewService(fstest.MapFS{}, nil), origin: origin, registry: newSessionRegistry(time.Now, rand.Reader, nil, context.Background())}
	invitation, err := e.registry.createInvitation(origin)
	if err != nil {
		t.Fatal(err)
	}
	credential := strings.TrimPrefix(invitation.URL, origin.String()+"/companion/#pair=")
	req := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pair", strings.NewReader(`{"invitation":"`+credential+`"}`))
	req.Host = origin.Host
	req.Header.Set("Origin", origin.String())
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	e.handlePair(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("pair status = %d, want %d: %s", w.Code, http.StatusOK, w.Body.String())
	}
}

func TestPairRejectsAmbiguousCredentialsAndCookies(t *testing.T) {
	t.Run("duplicate invitation", func(t *testing.T) {
		origin, _ := parseAdvertisedOrigin("https://phone.example:8443")
		e := &serviceEpoch{service: NewService(fstest.MapFS{}, nil), origin: origin, registry: newSessionRegistry(time.Now, rand.Reader, nil, context.Background())}
		invitation, _ := e.registry.createInvitation(origin)
		credential := strings.TrimPrefix(invitation.URL, origin.String()+"/companion/#pair=")
		req := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pair", strings.NewReader(`{"invitation":"invalid","invitation":"`+credential+`"}`))
		req.Host = origin.Host
		req.Header.Set("Origin", origin.String())
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		e.handlePair(w, req)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("ambiguous invitation status = %d, want %d", w.Code, http.StatusBadRequest)
		}
	})

	t.Run("duplicate session cookie", func(t *testing.T) {
		origin, _ := parseAdvertisedOrigin("https://phone.example:8443")
		e := &serviceEpoch{service: NewService(fstest.MapFS{}, nil), origin: origin, registry: newSessionRegistry(time.Now, rand.Reader, nil, context.Background())}
		invitation, _ := e.registry.createInvitation(origin)
		_, sessionCookie, err := e.registry.exchange(strings.TrimPrefix(invitation.URL, origin.String()+"/companion/#pair="), "A", "")
		if err != nil {
			t.Fatal(err)
		}
		invitation, _ = e.registry.createInvitation(origin)
		credential := strings.TrimPrefix(invitation.URL, origin.String()+"/companion/#pair=")
		req := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/pair", strings.NewReader(`{"invitation":"`+credential+`"}`))
		req.Host = origin.Host
		req.Header.Set("Origin", origin.String())
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: cookieName, Value: sessionCookie})
		req.AddCookie(&http.Cookie{Name: cookieName, Value: "ambiguous"})
		w := httptest.NewRecorder()
		e.handlePair(w, req)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("ambiguous cookie status = %d, want %d", w.Code, http.StatusBadRequest)
		}
	})
}

type cancellationDeadlineWriter struct {
	*httptest.ResponseRecorder
	cancel func()
}

func (w *cancellationDeadlineWriter) SetWriteDeadline(time.Time) error {
	w.cancel()
	return nil
}

func TestOutputDoesNotWriteAfterDeadlineCancelsScope(t *testing.T) {
	for _, kind := range []string{"json", "sse"} {
		t.Run(kind, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			ctx = context.WithValue(ctx, sessionContextKey{}, &requestScope{ctx: ctx})
			w := &cancellationDeadlineWriter{ResponseRecorder: httptest.NewRecorder(), cancel: cancel}
			if kind == "json" {
				writeJSON(w, ctx, http.StatusOK, map[string]string{"data": "protected"})
			} else if err := writeSSE(w, ctx, http.NewResponseController(w), "data: protected\n\n"); err == nil {
				t.Fatal("writeSSE succeeded after cancellation")
			}
			if w.Body.Len() != 0 {
				t.Fatalf("new %s output after cancellation: %q", kind, w.Body.String())
			}
		})
	}
}

func TestRevocationFencesRegisteredOutput(t *testing.T) {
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
	w := newBlockingDeadlineWriter()
	done := make(chan struct{})
	go func() {
		writeJSON(w, ctx, http.StatusOK, map[string]string{"data": "protected"})
		close(done)
	}()
	<-w.started
	registry.revoke(session.id)
	close(w.release)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("revoked output did not return")
	}
	if w.Body.Len() != 0 {
		t.Fatalf("revoked output wrote protected data: %q", w.Body.String())
	}
}

type blockingDeadlineWriter struct {
	*httptest.ResponseRecorder
	once    sync.Once
	started chan struct{}
	release chan struct{}
}

func newBlockingDeadlineWriter() *blockingDeadlineWriter {
	return &blockingDeadlineWriter{ResponseRecorder: httptest.NewRecorder(), started: make(chan struct{}), release: make(chan struct{})}
}

func (w *blockingDeadlineWriter) SetWriteDeadline(time.Time) error {
	block := false
	w.once.Do(func() {
		block = true
		close(w.started)
	})
	if block {
		<-w.release
	}
	return nil
}

func TestStaleEpochCannotDisableCurrentEpoch(t *testing.T) {
	service := NewService(fstest.MapFS{}, nil)
	oldEpoch := &serviceEpoch{service: service}
	currentEpoch := &serviceEpoch{service: service}
	service.active = currentEpoch
	if err := service.disableEpoch(oldEpoch, context.Background()); err != nil {
		t.Fatal(err)
	}
	if service.active != currentEpoch {
		t.Fatal("old epoch cancellation disabled the current epoch")
	}
}

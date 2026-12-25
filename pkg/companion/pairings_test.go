package companion

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDesktopPairingsSurviveRestartUntilRevocationOrLogout(t *testing.T) {
	trust := NewTrustStore(filepath.Join(t.TempDir(), "trust"))
	certificate, key := testCertificate(t)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	_ = listener.Close()
	origin := "https://" + address
	config := Config{BindAddress: address, AdvertisedOrigin: origin, CertificatePath: certificate, PrivateKeyPath: key}
	ctx := context.Background()
	start := func(cfg Config) *Service {
		t.Helper()
		s := NewDesktopService(nil, nil, trust)
		if err := s.Enable(ctx, cfg); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = s.Shutdown(ctx) })
		return s
	}
	stop := func(s *Service) {
		t.Helper()
		if err := s.Shutdown(ctx); err != nil {
			t.Fatal(err)
		}
	}
	check := func(client *http.Client, want int) SessionInfo {
		t.Helper()
		res := acceptanceRequest(t, client, http.MethodGet, origin+"/companion/api/v1/session", "", "")
		defer res.Body.Close()
		if res.StatusCode != want {
			t.Fatalf("session status %d, want %d", res.StatusCode, want)
		}
		var envelope struct{ Data SessionInfo }
		if want == http.StatusOK && json.NewDecoder(res.Body).Decode(&envelope) != nil {
			t.Fatal("invalid session response")
		}
		return envelope.Data
	}
	s := start(config)
	otherCert, otherKey := testCertificate(t)
	phone, other := acceptanceHTTPClient(t, certificate, otherCert), acceptanceHTTPClient(t, certificate)
	first := pairAcceptanceClient(t, phone, s)
	second := pairAcceptanceClient(t, other, s)
	unused, err := s.CreateInvitation()
	if err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(origin)
	cookie := phone.Jar.Cookies(u)[0]
	stop(s)
	data, err := os.ReadFile(filepath.Join(s.pairings.files.dir, first.ID+".json"))
	if err != nil || bytes.Contains(data, []byte(cookie.Value)) || bytes.Contains(data, []byte(first.CSRFToken)) {
		t.Fatal("saved pairing missing or contains raw credentials")
	}
	paused := NewDesktopService(nil, nil, trust)
	if paused.Status().Enabled || len(paused.ListSessions()) != 2 {
		t.Fatal("cannot manage saved phones before starting Companion")
	}
	if err := paused.RevokeSession(second.ID); err != nil {
		t.Fatal(err)
	}
	changed := config
	changed.CertificatePath, changed.PrivateKeyPath = otherCert, otherKey
	replaced := start(changed)
	check(phone, http.StatusUnauthorized)
	stop(replaced)

	resumed := start(config)
	session := check(phone, http.StatusOK)
	if session.ID != first.ID || session.CSRFToken == first.CSRFToken || session.CSRFToken == "" || !session.PairedAt.Equal(first.PairedAt) {
		t.Fatal("restored the wrong phone or reused stale request credentials")
	}
	check(other, http.StatusUnauthorized)
	if _, _, err := resumed.active.registry.exchange(strings.Split(unused.URL, "#pair=")[1], "", ""); err == nil {
		t.Fatal("an unused invitation survived desktop shutdown")
	}
	for _, tc := range []struct {
		csrf string
		want int
	}{{first.CSRFToken, http.StatusForbidden}, {session.CSRFToken, http.StatusNoContent}} {
		response := acceptanceRequest(t, phone, http.MethodPost, origin+"/companion/api/v1/logout", "{}", tc.csrf)
		_ = response.Body.Close()
		if response.StatusCode != tc.want {
			t.Fatalf("logout status %d, want %d", response.StatusCode, tc.want)
		}
	}
	stop(resumed)
	phone.Jar.SetCookies(u, []*http.Cookie{cookie})
	final := start(config)
	check(phone, http.StatusUnauthorized)
	pairAcceptanceClient(t, phone, final)
	if err := final.Disable(ctx); err != nil {
		t.Fatal(err)
	}
	start(config)
	check(phone, http.StatusUnauthorized)
}

func TestLogoutRetriesUntilSavedPairingIsRemoved(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "phones")
	store := &pairingStore{files: NewTrustStore(dir)}
	e, mux, origin := testEpoch(t)
	if err := e.registry.restorePairings(store, [32]byte{1}); err != nil {
		t.Fatal(err)
	}
	cookie, session := pairForTest(t, e, mux, origin)
	logout := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, origin.String()+"/companion/api/v1/logout", strings.NewReader("{}"))
		req.AddCookie(cookie)
		req.Header.Set("Origin", origin.String())
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Companion-CSRF", session.CSRFToken)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		return w
	}
	// Make the directory inaccessible on every platform, even when running as root.
	store.files.dir = filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(store.files.dir, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if w := logout(); w.Code != http.StatusServiceUnavailable || w.Header().Get("Set-Cookie") != "" {
		t.Fatal("logout cleared the browser cookie before deleting the saved pairing")
	}
	store.files.dir = dir
	if w := logout(); w.Code != http.StatusNoContent || w.Header().Get("Set-Cookie") == "" {
		t.Fatalf("retry did not complete logout, status %d", w.Code)
	}
	if records, err := store.load(); err != nil || len(records) != 0 || e.registry.authenticate(cookie.Value) != nil {
		t.Fatal("successfully retried logout left a pairing behind")
	}
}

func TestManagedPairingFollowsLeafRenewalOnlyOnTheSameOriginAndRoot(t *testing.T) {
	store := NewTrustStore(filepath.Join(t.TempDir(), "trust"))
	cfg := Config{BindAddress: "192.168.1.22:8443", AdvertisedOrigin: "https://192.168.1.22:8443"}
	binding := func() [32]byte {
		t.Helper()
		if _, err := store.Prepare("192.168.1.22"); err != nil {
			t.Fatal(err)
		}
		origin, tlsConfig, err := validateTLSConfig(cfg, store, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		result, err := pairingBinding(origin, tlsConfig, store)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	first := binding()
	if err := os.Remove(filepath.Join(store.dir, leafCertificateFile)); err != nil {
		t.Fatal(err)
	}
	if first != binding() {
		t.Fatal("renewing just the leaf changed the binding")
	}
	cfg.BindAddress, cfg.AdvertisedOrigin = "192.168.1.22:8444", "https://192.168.1.22:8444"
	if first == binding() {
		t.Fatal("an unrelated HTTPS origin shared the pairing")
	}
	cfg.BindAddress, cfg.AdvertisedOrigin = "192.168.1.22:8443", "https://192.168.1.22:8443"
	if err := store.Reset(); err != nil {
		t.Fatal(err)
	}
	if first == binding() {
		t.Fatal("a new trust root shared the pairing")
	}
}

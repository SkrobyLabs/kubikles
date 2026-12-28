package companion

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestCompanionPairingAndRevocation(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	svc := NewService(fstest.MapFS{"companion/index.html": &fstest.MapFile{Data: []byte("companion")}}, nil)
	svc.now = func() time.Time { return now }
	svc.entropy = &incrementalEntropy{}
	origin, err := parseAdvertisedOrigin("https://phone.example:8443")
	if err != nil {
		t.Fatal(err)
	}
	epochCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	e := &serviceEpoch{service: svc, origin: origin, registry: newSessionRegistry(svc.now, svc.entropy, nil, epochCtx)}
	e.serverIdentity.Fingerprint = strings.Repeat("64", 32)
	mux := http.NewServeMux()
	e.registerRoutes(mux)

	invitation, err := e.registry.createInvitation(origin)
	if err != nil {
		t.Fatal(err)
	}
	token := invitation.URL[len("https://phone.example:8443/companion/#pair="):]
	pair := httptest.NewRequest(http.MethodPost, "https://phone.example:8443/companion/api/v1/pair", strings.NewReader(`{"invitation":"`+token+`"}`))
	pair.Host = origin.Host
	pair.Header.Set("Origin", origin.String())
	pair.Header.Set("Content-Type", "application/json")
	pairResult := httptest.NewRecorder()
	mux.ServeHTTP(pairResult, pair)
	if pairResult.Code != http.StatusOK {
		t.Fatalf("pair = %d: %s", pairResult.Code, pairResult.Body.String())
	}
	if strings.Contains(pairResult.Body.String(), token) {
		t.Fatal("pairing token appeared in response")
	}
	cookie := pairResult.Result().Cookies()[0]
	if !cookie.Secure || !cookie.HttpOnly || cookie.SameSite != http.SameSiteStrictMode || cookie.Path != "/" || cookie.Domain != "" {
		t.Fatalf("unsafe cookie: %#v", cookie)
	}
	var response struct {
		Data SessionInfo `json:"data"`
	}
	if err := json.NewDecoder(pairResult.Body).Decode(&response); err != nil {
		t.Fatal(err)
	}
	if response.Data.CSRFToken == "" {
		t.Fatal("missing CSRF token")
	}
	if response.Data.ServerFingerprint != e.serverIdentity.Fingerprint {
		t.Fatal("pairing did not expose the current server certificate fingerprint")
	}

	get := httptest.NewRequest(http.MethodGet, "https://phone.example:8443/companion/api/v1/session", nil)
	get.Host = origin.Host
	get.AddCookie(cookie)
	getResult := httptest.NewRecorder()
	mux.ServeHTTP(getResult, get)
	if getResult.Code != http.StatusOK {
		t.Fatalf("session = %d", getResult.Code)
	}
	var refreshed struct{ Data SessionInfo }
	if err := json.NewDecoder(getResult.Body).Decode(&refreshed); err != nil || refreshed.Data.ServerFingerprint != e.serverIdentity.Fingerprint {
		t.Fatal("session fingerprint unavailable", err)
	}

	logout := httptest.NewRequest(http.MethodPost, "https://phone.example:8443/companion/api/v1/logout", strings.NewReader(`{}`))
	logout.Host = origin.Host
	logout.AddCookie(cookie)
	logout.Header.Set("Origin", origin.String())
	logout.Header.Set("Content-Type", "application/json")
	logout.Header.Set("X-Companion-CSRF", response.Data.CSRFToken)
	logoutResult := httptest.NewRecorder()
	mux.ServeHTTP(logoutResult, logout)
	if logoutResult.Code != http.StatusNoContent {
		t.Fatalf("logout = %d: %s", logoutResult.Code, logoutResult.Body.String())
	}
	if len(e.registry.listSessions()) != 0 {
		t.Fatal("logout left session active")
	}
}

func TestTLSLifecycleIsExplicit(t *testing.T) {
	svc := NewService(fstest.MapFS{"companion/index.html": &fstest.MapFile{Data: []byte("shell")}}, nil)
	changes := make(chan bool, 4)
	svc.OnStatusChanged(func() { changes <- svc.Status().Enabled })
	if status := svc.Status(); status.Enabled || status.BindAddress != "" {
		t.Fatalf("new service is active: %+v", status)
	}
	if err := svc.Enable(context.Background(), Config{}); err == nil {
		t.Fatal("invalid configuration enabled service")
	}
	if svc.Status().Enabled {
		t.Fatal("invalid enable published active service")
	}
	certificate, key := testCertificate(t)
	reserved, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := reserved.Addr().String()
	if err := reserved.Close(); err != nil {
		t.Fatal(err)
	}
	config := Config{BindAddress: address, AdvertisedOrigin: "https://" + address, CertificatePath: certificate, PrivateKeyPath: key}
	if err := svc.Enable(context.Background(), config); err != nil {
		t.Fatal(err)
	}
	defer svc.Disable(context.Background())
	client := acceptanceHTTPClient(t, certificate)
	response, err := client.Get("https://" + address + "/companion/")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("shell status = %d", response.StatusCode)
	}
	if err := svc.Disable(context.Background()); err != nil {
		t.Fatal(err)
	}
	if svc.Status().Enabled {
		t.Fatal("disable retained active service")
	}
	if len(changes) != 2 || !<-changes || <-changes {
		t.Fatal("only successful transitions should notify the desktop, once each")
	}
}

func TestCompanionStatusTracksUnexpectedListenerExit(t *testing.T) {
	svc, _ := acceptanceService(t, nil)
	changed := make(chan bool, 1)
	svc.OnStatusChanged(func() { changed <- svc.Status().Enabled })
	svc.mu.Lock()
	e := svc.active
	svc.mu.Unlock()
	if err := e.listener.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case enabled := <-changed:
		if enabled {
			t.Fatal("unexpected listener exit left companion enabled")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("desktop did not learn of the listener exit")
	}
	if svc.detach(e) || len(changed) != 0 {
		t.Fatal("an old listener emitted a duplicate change")
	}
}

func TestRevocationCancelsOnlyItsRequestScope(t *testing.T) {
	now := time.Now()
	r := newSessionRegistry(func() time.Time { return now }, &incrementalEntropy{}, nil, context.Background())
	origin, _ := parseAdvertisedOrigin("https://phone.example:8443")
	invitation, _ := r.createInvitation(origin)
	token := invitation.URL[len("https://phone.example:8443/companion/#pair="):]
	a, _, err := r.exchange(token, "A", "browser")
	if err != nil {
		t.Fatal(err)
	}
	invitation, _ = r.createInvitation(origin)
	token = invitation.URL[len("https://phone.example:8443/companion/#pair="):]
	b, _, err := r.exchange(token, "B", "browser")
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := mergeContexts(context.Background(), a.ctx)
	defer stop()
	r.revoke(a.id)
	select {
	case <-ctx.Done():
	case <-time.After(time.Second):
		t.Fatal("revocation did not cancel request")
	}
	select {
	case <-b.ctx.Done():
		t.Fatal("revoking A canceled B")
	default:
	}
}

func TestStaticAllowlist(t *testing.T) {
	svc := NewService(fstest.MapFS{"companion/index.html": &fstest.MapFile{Data: []byte("shell")}, "assets/app.js": &fstest.MapFile{Data: []byte("asset")}}, nil)
	origin, _ := parseAdvertisedOrigin("https://phone.example:8443")
	e := &serviceEpoch{service: svc, origin: origin, registry: newSessionRegistry(time.Now, &incrementalEntropy{}, nil, context.Background())}
	mux := http.NewServeMux()
	e.registerRoutes(mux)
	for path, want := range map[string]int{"/companion/": 200, "/assets/app.js": 200, "/": 404, "/api/call": 404, "/assets/app.js.map": 404} {
		r := httptest.NewRequest(http.MethodGet, "https://phone.example:8443"+path, nil)
		r.Host = origin.Host
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Errorf("%s = %d, want %d", path, w.Code, want)
		}
	}
}

type incrementalEntropy struct{ next byte }

func (r *incrementalEntropy) Read(p []byte) (int, error) {
	for i := range p {
		r.next++
		p[i] = r.next
	}
	return len(p), nil
}

var _ io.Reader = (*incrementalEntropy)(nil)

func testCertificate(t *testing.T) (string, string) {
	return testCertificateWithValidity(t, time.Now().Add(-time.Minute), time.Now().Add(time.Hour))
}

func testCertificateWithValidity(t *testing.T, notBefore, notAfter time.Time) (string, string) {
	t.Helper()
	privateKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "127.0.0.1"}, NotBefore: notBefore, NotAfter: notAfter, KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &privateKey.PublicKey, privateKey)
	if err != nil {
		t.Fatal(err)
	}
	directory := t.TempDir()
	certificate := filepath.Join(directory, "cert.pem")
	key := filepath.Join(directory, "key.pem")
	certFile, err := os.Create(certificate)
	if err != nil {
		t.Fatal(err)
	}
	if err := pem.Encode(certFile, &pem.Block{Type: "CERTIFICATE", Bytes: der}); err != nil {
		t.Fatal(err)
	}
	if err := certFile.Close(); err != nil {
		t.Fatal(err)
	}
	keyBytes, err := x509.MarshalPKCS8PrivateKey(privateKey)
	if err != nil {
		t.Fatal(err)
	}
	keyFile, err := os.Create(key)
	if err != nil {
		t.Fatal(err)
	}
	if err := pem.Encode(keyFile, &pem.Block{Type: "PRIVATE KEY", Bytes: keyBytes}); err != nil {
		t.Fatal(err)
	}
	if err := keyFile.Close(); err != nil {
		t.Fatal(err)
	}
	return certificate, key
}

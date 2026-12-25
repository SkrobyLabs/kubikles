package companion

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestManagedTLSUsesSavedIdentityWithoutExposingPaths(t *testing.T) {
	store := NewTrustStore(filepath.Join(t.TempDir(), "saved"))
	config := Config{BindAddress: "192.168.1.22:8443", AdvertisedOrigin: "https://192.168.1.22:8443"}
	if _, _, err := validateTLSConfig(config, store, time.Now()); err == nil {
		t.Fatal("started a missing setup")
	}
	if _, err := os.Stat(store.dir); !os.IsNotExist(err) {
		t.Fatal("starting a missing setup touched the trust directory")
	}
	first, err := store.Prepare("192.168.1.22")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.tlsCertificate("192.168.1.23"); err == nil {
		t.Fatal("silently switched a saved address")
	}
	der, err := store.Export("cer")
	if err != nil {
		t.Fatal(err)
	}
	root, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(root)
	origin, serverTLS, err := validateTLSConfig(config, NewTrustStore(store.dir), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	left, right := net.Pipe()
	defer left.Close()
	defer right.Close()
	server := tls.Server(left, serverTLS)
	client := tls.Client(right, &tls.Config{RootCAs: roots, ServerName: origin.Hostname(), MinVersion: tls.VersionTLS12})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- server.HandshakeContext(ctx) }()
	if err := client.HandshakeContext(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	store.now = func() time.Time { return time.Now().Add(80 * 24 * time.Hour) }
	if _, _, err := validateTLSConfig(config, store, store.now()); err != nil {
		t.Fatalf("could not renew leaf: %v", err)
	}
	next, err := store.Metadata()
	if err != nil || first.Fingerprint != next.Fingerprint || !next.LeafExpires.After(first.LeafExpires) {
		t.Fatalf("renewal did not preserve trust: %v", err)
	}
}

func TestTrustStoreRejectsEmptyAndOversizedState(t *testing.T) {
	for _, store := range []*TrustStore{nil, {}, NewTrustStore("")} {
		if _, err := store.Metadata(); err == nil {
			t.Fatal("empty store accepted")
		}
	}
	store := NewTrustStore(filepath.Join(t.TempDir(), "saved"))
	if _, err := store.Prepare("phone.example"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store.dir, rootKeyFile), make([]byte, maxTrustFileSize+1), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Metadata(); err == nil {
		t.Fatal("oversized key accepted")
	}
}

func TestTrustResetNeverRemovesUnrelatedFiles(t *testing.T) {
	store := NewTrustStore(filepath.Join(t.TempDir(), "saved"))
	first, err := store.Prepare("phone.example")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store.dir, "unrelated"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := store.Reset(); err == nil {
		t.Fatal("reset a directory containing an unrelated file")
	}
	if next, err := store.Metadata(); err != nil || next.Fingerprint != first.Fingerprint {
		t.Fatalf("refusing the reset changed the certificate: %v", err)
	}
}

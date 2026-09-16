package app

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"net"
	"os"
	"testing"
	"time"

	"testing/fstest"

	"kubikles/pkg/companion"
)

func TestCompanionManagementMethodsAreAbsentFromServerDispatcher(t *testing.T) {
	caller := NewAppMethodCaller(&App{})
	for _, method := range []string{
		"GetCompanionStatus", "EnableCompanion", "DisableCompanion",
		"CreateCompanionInvitation", "ListCompanionSessions", "RevokeCompanionSession",
	} {
		if _, err := caller.CallMethod(method, nil); err == nil {
			t.Errorf("%s was exposed by the server dispatcher", method)
		}
	}
}

func TestCompanionManagementMethodsFailClosedOutsideDesktopStartup(t *testing.T) {
	app := &App{}
	checks := map[string]func() error{
		"GetCompanionStatus":        func() error { _, err := app.GetCompanionStatus(); return err },
		"EnableCompanion":           func() error { return app.EnableCompanion(CompanionConfig{}) },
		"DisableCompanion":          func() error { return app.DisableCompanion() },
		"CreateCompanionInvitation": func() error { _, err := app.CreateCompanionInvitation(); return err },
		"ListCompanionSessions":     func() error { _, err := app.ListCompanionSessions(); return err },
		"RevokeCompanionSession":    func() error { return app.RevokeCompanionSession("session") },
	}
	for name, check := range checks {
		if err := check(); err == nil {
			t.Errorf("server-mode app exposed %s", name)
		}
	}
}

func TestCompanionEnableFailureAndDisableInvalidateInvitation(t *testing.T) {
	app := companionTestApp()
	if err := app.EnableCompanion(CompanionConfig{}); err == nil {
		t.Fatal("invalid companion configuration enabled")
	}
	if status, err := app.GetCompanionStatus(); err != nil || status.Enabled {
		t.Fatalf("invalid enable changed status: %+v, %v", status, err)
	}
	config := companionTestConfig(t)
	if err := app.EnableCompanion(config); err != nil {
		t.Fatal(err)
	}
	if _, err := app.CreateCompanionInvitation(); err != nil {
		t.Fatal(err)
	}
	if err := app.DisableCompanion(); err != nil {
		t.Fatal(err)
	}
	if _, err := app.CreateCompanionInvitation(); err == nil {
		t.Fatal("disable retained invitation admission")
	}
}

func TestCompanionShutdownCannotLeaveConcurrentEnableActive(t *testing.T) {
	app := companionTestApp()
	config := companionTestConfig(t)
	done := make(chan error, 1)
	go func() { done <- app.EnableCompanion(config) }()
	app.shutdownCompanion(context.Background())
	<-done
	if app.companionService.Status().Enabled {
		t.Fatal("concurrent enable remained active after shutdown")
	}
}

func companionTestApp() *App {
	return &App{companionService: companion.NewService(fstest.MapFS{"companion/index.html": &fstest.MapFile{Data: []byte("shell")}}, nil)}
}

func companionTestConfig(t *testing.T) CompanionConfig {
	t.Helper()
	privateKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	certificateTemplate := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "127.0.0.1"},
		NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour),
		KeyUsage: x509.KeyUsageKeyEncipherment | x509.KeyUsageDigitalSignature, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")},
	}
	certificateDER, err := x509.CreateCertificate(rand.Reader, certificateTemplate, certificateTemplate, &privateKey.PublicKey, privateKey)
	if err != nil {
		t.Fatal(err)
	}
	privateKeyDER, err := x509.MarshalECPrivateKey(privateKey)
	if err != nil {
		t.Fatal(err)
	}
	directory := t.TempDir()
	certificatePath := directory + "/cert.pem"
	privateKeyPath := directory + "/key.pem"
	if err := os.WriteFile(certificatePath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: certificateDER}), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(privateKeyPath, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: privateKeyDER}), 0600); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	return CompanionConfig{BindAddress: address, AdvertisedOrigin: "https://" + address, CertificatePath: certificatePath, PrivateKeyPath: privateKeyPath}
}

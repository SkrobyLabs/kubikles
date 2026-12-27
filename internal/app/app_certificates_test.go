package app

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"path/filepath"
	"testing"
	"testing/fstest"
	"time"
)

func TestCertificatePlugin(t *testing.T) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "test.example"},
		NotBefore:    time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	cert := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
	path := filepath.Join(t.TempDir(), "plugins.json")
	launch := func() *App {
		a := &App{}
		a.plugins = loadPlugins(a, fstest.MapFS{}, path, "", []bundledPlugin{certificatePlugin})
		return a
	}
	app := launch()
	first, err := app.GetCertificateInfo(cert)
	if err != nil || !first.IsCertificate || first.Subject.CommonName != "test.example" {
		t.Fatalf("first certificate: %+v, %v", first, err)
	}
	chain, err := app.GetAllCertificateInfo(cert + cert)
	if err != nil || len(chain) != 2 || chain[1].FingerprintSHA256 != first.FingerprintSHA256 {
		t.Fatalf("chain: %+v, %v", chain, err)
	}

	if _, err := app.SetPluginEnabled("cert-viewer", false); err != nil {
		t.Fatal(err)
	}
	if _, err := app.GetIngressCertificateInfo("test", "web", "uid", "tls"); err != errCertificateViewerDisabled {
		t.Fatal("disabled viewer attempted a TLS read")
	}
	if _, err := app.GetCertificateInfo(cert); err != errCertificateViewerDisabled {
		t.Fatalf("disabled viewer returned %v", err)
	}
	if _, err := app.GetAllCertificateInfo(cert); err != errCertificateViewerDisabled {
		t.Fatalf("disabled chain viewer returned %v", err)
	}
	app = launch()
	if app.GetPlugins()[0].Active {
		t.Fatal("disabled viewer started after restart")
	}
	if _, err := app.SetPluginEnabled("cert-viewer", true); err != nil {
		t.Fatal(err)
	}
	if first, err := app.GetCertificateInfo(cert); err != nil || !first.IsCertificate {
		t.Fatalf("live re-enable failed: %v, %v", first, err)
	}
}

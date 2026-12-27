package app

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"testing/fstest"

	"kubikles/pkg/companion"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

func TestCompanionManagementMethodsAreAbsentFromServerDispatcher(t *testing.T) {
	caller := NewAppMethodCaller(&App{})
	methods := reflect.TypeOf(&App{})
	for i := 0; i < methods.NumMethod(); i++ {
		method := methods.Method(i).Name
		if !strings.Contains(method, "Companion") {
			continue
		}
		if _, err := caller.CallMethod(method, nil); err == nil || err.Error() != fmt.Sprintf("method %q not found", method) {
			t.Errorf("%s was exposed by the server dispatcher: %v", method, err)
		}
	}
}

func TestCompanionPluginStartup(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("XDG_CONFIG_HOME", dir)
	t.Setenv("APPDATA", dir)
	path := filepath.Join(dir, "plugins.json")
	catalog := []bundledPlugin{companionPlugin}
	assets := fstest.MapFS{"frontend/dist/companion/index.html": &fstest.MapFile{Data: []byte("shell")}}
	server := &App{}
	server.plugins = loadPlugins(server, nil, path, "", catalog)
	if len(server.GetPlugins()) != 0 || server.companionService != nil || server.companionTrust != nil {
		t.Fatal("Companion is available in server mode")
	}
	desktop := &App{}
	desktop.plugins = loadPlugins(desktop, assets, path, "", catalog)
	status, err := desktop.GetCompanionStatus()
	if err != nil || status.Enabled || desktop.companionTrust == nil {
		t.Fatalf("expected an idle desktop service, got %+v, %v", status, err)
	}
	if _, err := desktop.SetPluginEnabled("companion", false); err != nil {
		t.Fatal(err)
	}
	desktop.shutdown(context.Background())
	if _, err := desktop.GetCompanionStatus(); err == nil {
		t.Fatal("shutdown left Companion available")
	}
	next := &App{}
	next.plugins = loadPlugins(next, assets, path, "", catalog)
	if next.companionService != nil || next.companionTrust != nil || len(next.plugins.hooks) != 0 {
		t.Fatal("disabled Companion initialized its service or trust store")
	}
	if _, err := next.GetCompanionSetupInfo(); err == nil {
		t.Fatal("disabled Companion exposed setup")
	}
}

func TestCompanionManagementMethodsFailClosedOutsideDesktopStartup(t *testing.T) {
	app := &App{}
	checks := map[string]func() error{
		"GetCompanionStatus":        func() error { _, err := app.GetCompanionStatus(); return err },
		"EnableCompanion":           func() error { return app.EnableCompanion(CompanionConfig{}) },
		"DisableCompanion":          func() error { return app.DisableCompanion() },
		"CancelCompanionInvitation": func() error { return app.CancelCompanionInvitation("id") },
		"CreateCompanionInvitation": func() error { _, err := app.CreateCompanionInvitation(); return err },
		"ListCompanionSessions":     func() error { _, err := app.ListCompanionSessions(); return err },
		"RevokeCompanionSession":    func() error { return app.RevokeCompanionSession("session") },
		"GetCompanionSetupInfo":     func() error { _, err := app.GetCompanionSetupInfo(); return err },
		"PrepareCompanionTrust":     func() error { _, err := app.PrepareCompanionTrust("192.168.1.2"); return err },
		"ExportCompanionTrust":      func() error { return app.ExportCompanionTrust("cer") },
		"SelectCompanionTLSFile":    func() error { _, err := app.SelectCompanionTLSFile("privateKeyPath"); return err },
		"ResetCompanionTrust":       func() error { return app.ResetCompanionTrust() },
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

func TestCompanionManagedTrustRequiresDisabledLifecycle(t *testing.T) {
	app := companionTestApp()
	trustDir := t.TempDir() + "/trust"
	app.companionTrust = companion.NewTrustStore(trustDir)
	if _, err := app.PrepareCompanionTrust("192.168.1.2"); err != nil {
		t.Fatal(err)
	}
	if err := app.EnableCompanion(companionTestConfig(t)); err != nil {
		t.Fatal(err)
	}
	if err := app.ResetCompanionTrust(); err == nil {
		t.Fatal("reset while enabled succeeded")
	}
	if err := app.DisableCompanion(); err != nil {
		t.Fatal(err)
	}
	if err := app.ResetCompanionTrust(); err != nil {
		t.Fatal(err)
	}
}

func TestManagedEnableWhileActiveDoesNotMutateTrust(t *testing.T) {
	app := companionTestApp()
	trustDir := filepath.Join(t.TempDir(), "trust")
	app.companionTrust = companion.NewTrustStore(trustDir)
	if _, err := app.PrepareCompanionTrust("192.168.1.2"); err != nil {
		t.Fatal(err)
	}
	beforeMetadata, err := app.companionTrust.Metadata()
	if err != nil {
		t.Fatal(err)
	}
	beforeLeaf, err := os.ReadFile(filepath.Join(trustDir, "leaf-cert.pem"))
	if err != nil {
		t.Fatal(err)
	}
	beforeKey, err := os.ReadFile(filepath.Join(trustDir, "leaf-key.pem"))
	if err != nil {
		t.Fatal(err)
	}
	beforeHost, err := os.ReadFile(filepath.Join(trustDir, "leaf-host"))
	if err != nil {
		t.Fatal(err)
	}
	if err := app.EnableCompanion(companionTestConfig(t)); err != nil {
		t.Fatal(err)
	}
	defer app.DisableCompanion()

	if err := app.EnableCompanion(CompanionConfig{CertificateMode: "managed", AdvertisedOrigin: "192.168.1.3"}); err == nil {
		t.Fatal("managed enable while active succeeded")
	}
	afterMetadata, err := app.companionTrust.Metadata()
	if err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string][]byte{
		"leaf-cert.pem": beforeLeaf,
		"leaf-key.pem":  beforeKey,
		"leaf-host":     beforeHost,
	} {
		got, err := os.ReadFile(filepath.Join(trustDir, name))
		if err != nil || string(got) != string(want) {
			t.Fatalf("%s changed after rejected managed enable: %v", name, err)
		}
	}
	if afterMetadata != beforeMetadata {
		t.Fatalf("trust metadata changed after rejected managed enable: before=%+v after=%+v", beforeMetadata, afterMetadata)
	}
}

func TestSelectCompanionTLSFile(t *testing.T) {
	app := companionTestApp()
	original := openCompanionTLSFileDialog
	defer func() { openCompanionTLSFileDialog = original }()
	var prompts []runtime.OpenDialogOptions
	path := "C:\\TLS Files\\my cert.pem"
	openCompanionTLSFileDialog = func(_ context.Context, options runtime.OpenDialogOptions) (string, error) {
		prompts = append(prompts, options)
		return path, nil
	}
	if _, err := app.SelectCompanionTLSFile("unknown"); err == nil || len(prompts) != 0 {
		t.Fatal("invalid selection opened a dialog")
	}
	got, err := app.SelectCompanionTLSFile("certificatePath")
	if err != nil || got != path || len(prompts) != 1 || !strings.Contains(prompts[0].Filters[0].Pattern, "*.crt") {
		t.Fatalf("certificate picker = %q, %v, %#v", got, err, prompts)
	}
	path = ""
	got, err = app.SelectCompanionTLSFile("privateKeyPath")
	if err != nil || got != "" || len(prompts) != 2 || !strings.Contains(prompts[1].Filters[0].Pattern, "*.key") {
		t.Fatalf("cancelled key picker = %q, %v, %#v", got, err, prompts)
	}
	if app.companionService.Status().Enabled {
		t.Fatal("choosing a file opened a listener")
	}
}

func TestCompanionTrustExportCancelWriteFailureAndPrivateDestination(t *testing.T) {
	app := companionTestApp()
	trustDir := t.TempDir() + "/trust"
	app.companionTrust = companion.NewTrustStore(trustDir)
	if _, err := app.PrepareCompanionTrust("192.168.1.2"); err != nil {
		t.Fatal(err)
	}
	original := saveCompanionTrustFileDialog
	defer func() { saveCompanionTrustFileDialog = original }()
	saveCompanionTrustFileDialog = func(context.Context, runtime.SaveDialogOptions) (string, error) { return "", nil }
	if err := app.ExportCompanionTrust("cer"); err != nil {
		t.Fatalf("cancel = %v", err)
	}
	saveCompanionTrustFileDialog = func(context.Context, runtime.SaveDialogOptions) (string, error) {
		return t.TempDir() + "/missing/export.cer", nil
	}
	if err := app.ExportCompanionTrust("cer"); err == nil {
		t.Fatal("write failure succeeded")
	}
	saveCompanionTrustFileDialog = func(context.Context, runtime.SaveDialogOptions) (string, error) {
		return filepath.Join(trustDir, "export.cer"), nil
	}
	if err := app.ExportCompanionTrust("cer"); err == nil {
		t.Fatal("private destination succeeded")
	}
	privateKey := filepath.Join(trustDir, "root-key.pem")
	before, err := os.ReadFile(privateKey)
	if err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(t.TempDir(), "trust-alias")
	if err := os.Symlink(trustDir, alias); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	saveCompanionTrustFileDialog = func(context.Context, runtime.SaveDialogOptions) (string, error) {
		return filepath.Join(alias, "root-key.pem"), nil
	}
	if err := app.ExportCompanionTrust("cer"); err == nil {
		t.Fatal("symlink alias to private destination succeeded")
	}
	after, err := os.ReadFile(privateKey)
	if err != nil || string(after) != string(before) {
		t.Fatalf("private key changed through symlink alias: %v", err)
	}
}

func companionTestApp() *App {
	return &App{companionState: companionState{companionService: companion.NewService(fstest.MapFS{"companion/index.html": &fstest.MapFile{Data: []byte("shell")}}, nil)}}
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

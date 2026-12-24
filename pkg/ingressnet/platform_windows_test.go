package ingressnet

import (
	"context"
	"net"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"golang.org/x/sys/windows"

	"kubikles/pkg/ingressproxy"
)

func TestWindowsIngressReservation(t *testing.T) {
	a, b := newPlatformResolver(), newPlatformResolver()
	if err := a.Acquire(); err != nil {
		t.Fatal(err)
	}
	defer a.Release()
	if err := b.Acquire(); err == nil {
		_ = b.Release()
		t.Fatal("second instance acquired the machine-wide reservation")
	}
	if err := a.Release(); err != nil {
		t.Fatal(err)
	}
	if err := b.Acquire(); err != nil {
		t.Fatal(err)
	}
	if err := b.Release(); err != nil {
		t.Fatal(err)
	}
}

func TestIdleWindowsCloseDoesNotRequestDNSAccess(t *testing.T) {
	resolver := &fakeResolver{fail: true}
	manager := &Manager{resolver: resolver}
	if err := manager.Close(); err != nil || resolver.applies != 0 {
		t.Fatalf("closing an unused manager started DNS reconciliation: %v", err)
	}
}

func TestCancelledIdleResetDoesNotPromptOnQuit(t *testing.T) {
	resolver := &fakeResolver{err: &PreflightError{nrptError(15, "")}}
	manager := &Manager{resolver: resolver}
	if err := manager.Apply(nil); err == nil {
		t.Fatal("expected a cancelled DNS reset")
	}
	if err := manager.Close(); err != nil || resolver.applies != 1 || !resolver.released {
		t.Fatalf("quit retried a cancelled DNS reset: calls=%d, err=%v", resolver.applies, err)
	}
}

// This opt-in test uses the real Windows DNS Client. Only run on a disposable
// elevated Windows host. Refuse to reconcile any pre-existing Kubikles rules.
func TestWindowsSystemDNS(t *testing.T) {
	if os.Getenv("KUBIKLES_TEST_WINDOWS_NRPT") != "1" {
		t.Skip("set KUBIKLES_TEST_WINDOWS_NRPT=1 on an isolated Windows test host")
	}
	if !windows.GetCurrentProcessToken().IsElevated() {
		t.Fatal("this integration test needs an elevated test host")
	}
	exe, err := powerShellPath()
	if err != nil {
		t.Fatal(err)
	}
	manager := NewManager(nil)
	if err := manager.resolver.Acquire(); err != nil {
		t.Fatal(err)
	}
	defer manager.resolver.Release()
	assertClean := func() {
		t.Helper()
		out, err := exec.Command(exe, "-NoProfile", "-NonInteractive", "-Command",
			`$ErrorActionPreference = 'Stop'; Get-DnsClientNrptRule | Where-Object { $_.Comment -like 'Kubikles ingress v1 *' } | Select-Object -ExpandProperty Name`).CombinedOutput()
		if err != nil || len(strings.TrimSpace(string(out))) != 0 {
			t.Fatalf("expected an isolated host with no Kubikles DNS rules, got %s (%v)", out, err)
		}
	}
	assertClean()
	domain := "kubikles-" + uuid.NewString() + ".test"
	route := ingressproxy.Route{ID: "integration", Domains: []string{domain}, HTTPBackend: "127.0.0.1:12345"}
	defer func() {
		if err := manager.Apply(nil); err != nil {
			t.Errorf("DNS cleanup: %v", err)
		}
		assertClean()
	}()
	if err := manager.Apply([]ingressproxy.Route{route}); err != nil {
		t.Fatal(err)
	}
	for _, host := range []string{domain, "new.app." + domain} {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		addresses, err := net.DefaultResolver.LookupIP(ctx, "ip4", host+".")
		cancel()
		if err != nil || len(addresses) != 1 || !addresses[0].Equal(net.IPv4(127, 0, 0, 1)) {
			t.Errorf("Windows DNS lookup for %s: %v, %v", host, addresses, err)
		}
	}
}

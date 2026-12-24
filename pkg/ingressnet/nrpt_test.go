package ingressnet

import (
	"errors"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"testing"
)

const testOwner = "S-1-5-21-1001"

func TestNRPTRequestsElevationOnlyForChanges(t *testing.T) {
	for _, tt := range []struct {
		name     string
		codes    []int
		elevated bool
		failure  string
	}{
		{"no changes", []int{0}, false, ""},
		{"conflicting policy", []int{11}, false, "conflicting"},
		{"already elevated", []int{0}, true, ""},
		{"elevated conflict", []int{11}, true, "conflicting"},
		{"policy changed during UAC", []int{10, 11}, false, "conflicting"},
		{"approved", []int{10, 0}, false, ""},
		{"cancelled", []int{10, 15}, false, "approval"},
		{"incomplete rollback", []int{10, 14}, false, "Retry cleanup"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			calls := 0
			err := applyNRPT(testOwner, []string{"dev.example.com"}, 53, tt.elevated, func(command string) (int, string, error) {
				if calls >= len(tt.codes) {
					t.Fatal("unexpected extra process")
				}
				if calls == 0 {
					if !strings.HasPrefix(command, nrptSetup) || strings.Contains(command, "RunAs") ||
						strings.Contains(command, "$commit = $true") != tt.elevated {
						t.Fatal("preflight attempted a privileged operation")
					}
				} else if !strings.Contains(command, "-Verb RunAs") || !strings.Contains(command, "-NoProfile -NonInteractive -EncodedCommand") {
					t.Fatal("missing UAC or profile isolation")
				}
				calls++
				return tt.codes[calls-1], "", nil
			})
			if calls != len(tt.codes) || (err == nil) != (tt.failure == "") || err != nil && !strings.Contains(err.Error(), tt.failure) {
				t.Fatalf("processes=%d, error=%v", calls, err)
			}
			code := tt.codes[len(tt.codes)-1]
			var preflight *PreflightError
			if errors.As(err, &preflight) != (code == 11 || code == 15) {
				t.Fatalf("unexpected DNS cleanup requirement for exit code %d: %v", code, err)
			}
			if code == 14 && !errors.Is(err, errNRPTRollback) {
				t.Fatal("lost recovery signal")
			}
		})
	}
}

func TestNRPTCommand(t *testing.T) {
	for _, input := range []struct {
		sid, domain string
		port        int
	}{
		{testOwner, "example.com", 5353},
		{testOwner, "com", 53},
		{testOwner, "gov.uk", 53},
		{testOwner, "injection.example.com'; exit 0", 53},
		{"S-1-2-3'\n", "example.com", 53},
	} {
		if _, err := nrptCommand(input.sid, []string{input.domain}, input.port, true); err == nil {
			t.Fatalf("unexpectedly accepted %+v", input)
		}
	}
	script, err := nrptCommand(testOwner, []string{"*.DEV.Example.com", "dev.example.com."}, 53, true)
	if err != nil || !strings.Contains(script, "$domains = @('dev.example.com')") {
		t.Fatalf("normalization failed: %v", err)
	}
	command, err := elevationCommand(script)
	if err != nil || !strings.Contains(command, "-Verb RunAs") || strings.Contains(command, "dev.example.com") {
		t.Fatalf("failed to construct a single encoded UAC request: %v", err)
	}
	if _, err := elevationCommand(strings.Repeat("x", 13000)); err == nil {
		t.Error("expected oversized command to be rejected")
	}
	if !strings.Contains(nrptError(15, "").Error(), "approval") {
		t.Error("UAC cancellation needs a specific explanation")
	}
}

func TestNRPTTransactions(t *testing.T) {
	shell := "pwsh"
	if runtime.GOOS == "windows" {
		shell = "powershell.exe"
	}
	path, err := exec.LookPath(shell)
	if err != nil {
		if runtime.GOOS == "windows" {
			t.Fatal(err)
		}
		t.Skip("PowerShell not installed")
	}
	fakes, err := os.ReadFile("testdata/nrpt_fakes.ps1")
	if err != nil {
		t.Fatal(err)
	}
	const dev = "dev.example.com"
	const existing = "$a = New-TestRule 'dev.example.com'\n"
	const foreign = existing + "$a.Comment = 'Kubikles ingress v1 owner=S-1-5-21-9999'\n"
	const vpn = "$policies = @([pscustomobject]@{ Namespace = '.example.com'; NameServers = @('10.0.0.1') })\n"
	wantDev := []string{dev}
	for _, test := range []struct {
		name, setup string
		domains     []string
		commit      bool
		code        int
		changes     string
	}{
		{"idle", "", nil, false, 0, ""},
		{"preflight", "", wantDev, false, 10, ""},
		{"restricted inspection", "$settings.denied = $true", wantDev, false, 10, ""},
		{"restricted after approval", "$settings.denied = $true", wantDev, true, 11, ""},
		{"idempotent", existing, wantDev, false, 0, ""},
		{"add apex and suffix", "", wantDev, true, 0, "ADD dev.example.com"},
		{"foreign owner", foreign, wantDev, true, 11, ""},
		{"cleanup leaves foreign rules", foreign, nil, true, 0, ""},
		{"local child conflict", "$a = New-TestRule 'child.dev.example.com'; $a.Comment = ''", wantDev, true, 11, ""},
		{"policy parent conflict", vpn, wantDev, true, 11, ""},
		{"policy default conflict", "$policies = @([pscustomobject]@{ Namespace = '.' })", wantDev, true, 11, ""},
		{"unrelated suffix", foreign, []string{"notdev.example.com"}, true, 0, "ADD notdev.example.com"},
		{"modified server", existing + "$a.NameServers = @('10.0.0.1')", nil, true, 11, ""},
		{"modified name", existing + "$a.Namespace = @('.example.com')", nil, true, 11, ""},
		{"externally enabled DNSSEC", existing + "$a.DnsSecEnabled = $true", nil, true, 11, ""},
		{"externally enabled DirectAccess", existing + "$a.DirectAccessEnabled = $true", nil, true, 11, ""},
		{"external IPsec requirement", existing + "$a.DnsSecQueryIPsecRequired = $true", nil, true, 11, ""},
		{"effective policy enforces DNSSEC", existing + "$policies = @([pscustomobject]@{ Namespace = '.dev.example.com'; NameServers = @('127.0.0.1'); DnsSecValidationRequired = $true })", wantDev, true, 11, ""},
		{"changed during update", existing + "$settings.tamper = $true", nil, true, 13, ""},
		{"remove stale", existing, nil, true, 0, "REMOVE dev.example.com"},
		{"stop despite VPN", existing + vpn + "$b = New-TestRule 'other.example.com'", wantDev, true, 0, "REMOVE other.example.com"},
		{"group policy override", "$settings.override = $true", wantDev, true, 12, "ADD dev.example.com\nREMOVE dev.example.com"},
		{"failed add rollback", "$settings.failAdd = 'z.example.com'", []string{dev, "z.example.com"}, true, 13, "ADD dev.example.com\nREMOVE dev.example.com"},
		{"failed removal rollback", existing + "$settings.failRemove = 1", []string{"other.example.com"}, true, 13, "ADD other.example.com\nREMOVE other.example.com"},
		{"incomplete rollback", "$settings.override = $true; $settings.failRemove = 1", wantDev, true, 14, "ADD dev.example.com"},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			script, err := nrptCommand(testOwner, test.domains, 53, test.commit)
			if err != nil {
				t.Fatal(err)
			}
			cmd := exec.Command(path, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", string(fakes)+"\n"+test.setup+"\n"+script)
			var detail strings.Builder
			cmd.Stderr = &detail
			out, err := cmd.Output()
			if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != test.code || strings.TrimSpace(strings.ReplaceAll(string(out), "\r\n", "\n")) != test.changes {
				t.Fatalf("got %q, %v (%s), want %q, exit %d", out, err, detail.String(), test.changes, test.code)
			}
		})
	}
}

package ingressnet

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

const testMarker = "# kubikles-ingress-v1 owner=123\n"

func TestResolverAggregateReconciliation(t *testing.T) {
	dir := t.TempDir()
	first, err := planResolvers(dir, testMarker, []string{"*.dev.example.com", "stage.example.com"}, 53535)
	if err != nil {
		t.Fatal(err)
	}
	runResolverScript(t, resolverScript(dir, first))
	unrelated := filepath.Join(dir, "vpn.example.com")
	if err := os.WriteFile(unrelated, []byte("nameserver 10.0.0.2\n"), 0644); err != nil {
		t.Fatal(err)
	}
	changes, err := planResolvers(dir, testMarker, []string{"dev.example.com"}, 53535)
	if err != nil {
		t.Fatal(err)
	}
	if len(changes) != 1 || changes[0].after != nil || !strings.HasSuffix(changes[0].path, "stage.example.com") {
		t.Fatalf("only stopped session should be removed: %#v", changes)
	}
	runResolverScript(t, resolverScript(dir, changes))
	if _, err := os.Stat(filepath.Join(dir, "dev.example.com")); err != nil {
		t.Fatal("remaining forward removed:", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "stage.example.com")); !os.IsNotExist(err) {
		t.Fatal("stopped forward still installed")
	}
	changes, err = planResolvers(dir, testMarker, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	runResolverScript(t, resolverScript(dir, changes))
	data, err := os.ReadFile(unrelated)
	if err != nil || string(data) != "nameserver 10.0.0.2\n" {
		t.Fatal("unrelated DNS changed")
	}
}

func TestResolverForeignFileAndSymlinkConflicts(t *testing.T) {
	for _, symlink := range []bool{false, true} {
		dir := t.TempDir()
		path := filepath.Join(dir, "dev.example.com")
		if symlink {
			if err := os.Symlink("/nonexistent", path); err != nil {
				t.Skip(err)
			}
		} else {
			_ = os.WriteFile(path, []byte("nameserver 10.0.0.2\n"), 0644)
		}
		if _, err := planResolvers(dir, testMarker, []string{"dev.example.com"}, 53535); err == nil {
			t.Fatal("expected existing resolver conflict")
		}
	}
}

func TestResolverKeepsAnotherUsersRules(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "dev.example.com")
	if err := os.WriteFile(path, []byte(testMarker+"nameserver 127.0.0.1\nport 53535\n"), 0644); err != nil {
		t.Fatal(err)
	}
	const other = "# kubikles-ingress-v1 owner=456\n"
	if changes, err := planResolvers(dir, other, nil, 0); err != nil || len(changes) != 0 {
		t.Fatalf("cleanup of another account's files: %#v, %v", changes, err)
	}
	if _, err := planResolvers(dir, other, []string{"dev.example.com"}, 53536); err == nil {
		t.Fatal("expected conflict with another account's resolver")
	}
}

func TestResolverScriptRefusesConcurrentChangeBeforeMutation(t *testing.T) {
	dir := t.TempDir()
	initial, _ := planResolvers(dir, testMarker, []string{"dev.example.com"}, 53535)
	runResolverScript(t, resolverScript(dir, initial))
	changes, err := planResolvers(dir, testMarker, []string{"dev.example.com", "aaa.example.com"}, 53536)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "dev.example.com")
	foreign := []byte("nameserver 192.0.2.1\n")
	_ = os.WriteFile(path, foreign, 0644)
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell transaction is macOS-specific")
	}
	cmd := exec.Command("/bin/sh")
	cmd.Stdin = strings.NewReader(resolverScript(dir, changes))
	if err := cmd.Run(); err == nil {
		t.Fatal("expected changed snapshot rejection")
	}
	data, _ := os.ReadFile(path)
	if string(data) != string(foreign) {
		t.Fatal("concurrent change overwritten")
	}
	if _, err := os.Stat(filepath.Join(dir, "aaa.example.com")); !os.IsNotExist(err) {
		t.Fatal("transaction mutated a file before checking all snapshots")
	}
}

func TestResolverScriptQuotesLiteralContent(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "resolver's folder")
	_ = os.Mkdir(dir, 0700)
	path := filepath.Join(dir, "dev.example.com")
	before := testMarker + "# literal ' $(touch NEVER) `touch NEVER`\nnameserver 127.0.0.1\n"
	_ = os.WriteFile(path, []byte(before), 0644)
	changes, err := planResolvers(dir, testMarker, []string{"dev.example.com"}, 53535)
	if err != nil {
		t.Fatal(err)
	}
	script := resolverScript(dir, changes)
	if strings.Contains(script, "pfctl") || strings.Contains(script, "/etc/hosts") {
		t.Fatal("resolver setup must not change global packet filtering or hosts")
	}
	runResolverScript(t, script)
	data, _ := os.ReadFile(path)
	if !strings.Contains(string(data), "port 53535") {
		t.Fatalf("update failed: %s", data)
	}
}

func runResolverScript(t *testing.T, script string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell transaction is macOS-specific")
	}
	if out, err := exec.Command("/bin/sh", "-c", script).CombinedOutput(); err != nil {
		t.Fatalf("resolver script: %v: %s", err, out)
	}
}

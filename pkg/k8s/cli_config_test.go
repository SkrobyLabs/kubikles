package k8s

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestDesktopAndCLIConfigIsolation(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	write := func(path, ctx string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		data := fmt.Sprintf(`{"apiVersion":"v1","kind":"Config","current-context":"%[1]s","contexts":[{"name":"%[1]s","context":{"cluster":"%[1]s"}}],"clusters":[{"name":"%[1]s","cluster":{"server":"https://%[1]s.invalid"}}]}`, ctx)
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	primary := filepath.Join(home, ".kube", "config")
	extra := filepath.Join(home, "desktop-extra")
	cli := filepath.Join(home, "jumpbox")
	write(primary, "desktop")
	write(extra, "extra")
	write(cli, "jumpbox")
	t.Setenv("KUBECONFIG", cli)
	desktop, err := NewClient()
	if err != nil {
		t.Fatal(err)
	}
	terminal, err := NewCLIClient("")
	if err != nil {
		t.Fatal(err)
	}
	merged, err := NewClientForContext("extra", []string{extra})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		client  *Client
		context string
		paths   []string
	}{
		{desktop, "desktop", []string{primary}},
		{terminal, "jumpbox", []string{cli}},
		{merged, "extra", []string{primary, extra}},
	} {
		if !slices.Equal(tc.client.KubeconfigPaths(), tc.paths) || tc.client.GetCurrentContext() != tc.context {
			t.Fatalf("%s resolved as %s from %v", tc.context, tc.client.GetCurrentContext(), tc.client.KubeconfigPaths())
		}
		cfg, err := tc.client.GetRestConfigForContext(tc.context)
		if err != nil || cfg.Host != "https://"+tc.context+".invalid" {
			t.Fatalf("wrong REST endpoint for %s: %v", tc.context, err)
		}
	}
}

package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLocalPluginGitExecutable(t *testing.T) {
	dir, git := localGitRepo(t)
	data := []byte(pluginExample(t, "resource-name.wasm"))
	file := filepath.Join(dir, "name.wasm")
	if err := os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	git("add", ".")
	git("commit", "-qm", "Ship resource-name WebAssembly tool")
	path := filepath.Join(t.TempDir(), "plugins.json")
	a := localTestHost(t, path, "")
	selectGitFile(a, file)
	review, err := a.PreviewLocalPluginFromGit()
	if err != nil {
		t.Fatal(err)
	}
	s := review.Plugin
	if s.ID != "local:resource-name" || s.Local.Kind != "wasm-tool" || s.Local.Git.Commit != git("rev-parse", "HEAD") ||
		s.Permissions[localRunPermission] || s.Active || s.Enabled {
		t.Fatalf("unexpected review %+v", s)
	}
	run := func() (string, error) {
		return a.RunLocalPlugin(s.ID, s.Local.Revision, "  PAYMENTS / Checkout API v2.3 (Canary) ")
	}
	denied := func() {
		t.Helper()
		if value, err := run(); err == nil || value != "" {
			t.Fatalf("unexpected output %q, %v", value, err)
		}
	}
	denied()
	list, err := a.InstallLocalPluginFromGit(review.Token)
	if err != nil || list[1].Enabled || list[1].Permissions[localRunPermission] {
		t.Fatal(err, list)
	}
	installed := filepath.Join(a.plugins.local.dir, s.Local.File)
	if got, err := os.ReadFile(installed); err != nil || !bytes.Equal(got, data) {
		t.Fatal("installed module differs from the Git blob")
	}
	denied()
	if _, err := a.SetPluginEnabled(s.ID, true); err != nil {
		t.Fatal(err)
	}
	denied()
	if status := pluginByID(t, a, s.ID); status.Active || status.UnavailableReason == "" {
		t.Fatalf("missing permission did not block the tool: %+v", status)
	}
	if _, err := a.SetPluginPermission(s.ID, localRunPermission, true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.RunLocalPlugin(s.ID, "wrong-revision", "text"); err == nil {
		t.Fatal("stale revision accepted")
	}
	for i := 0; i < 2; i++ {
		value, err := run()
		if err != nil || value != "payments-checkout-api-v2-3-canary" {
			t.Fatalf("wrong output %q, %v", value, err)
		}
		t.Logf("commit %s returned %q", s.Local.Git.Commit, value)
		a = localTestHost(t, path, "")
	}
	if _, err := a.SetPluginPermission(s.ID, localRunPermission, false); err != nil {
		t.Fatal(err)
	}
	denied()
	if _, err := a.SetPluginPermission(s.ID, localRunPermission, true); err != nil {
		t.Fatal(err)
	}
	edited := bytes.Replace(data, []byte("Resource Name"), []byte("Renamed Tool!"), 1)
	if err := os.WriteFile(installed, edited, 0600); err != nil {
		t.Fatal(err)
	}
	denied()
	list, err = a.RescanLocalPlugins()
	if err != nil || len(list) != 2 || list[1].Enabled || list[1].Permissions[localRunPermission] || list[1].Local.Git != nil {
		t.Fatal("modified tool retained source or grants", err, list)
	}
	denied()
	if _, err := a.RemoveLocalPlugin(s.ID, list[1].Local.Revision); err != nil {
		t.Fatal(err)
	}
	denied()
}

func TestLocalPluginWasmFileAndCancellation(t *testing.T) {
	const name = "name.wasm"
	data := []byte(pluginExample(t, "resource-name.wasm"))
	encoded := base64.StdEncoding.EncodeToString(data)
	for _, action := range []string{"disable", "revoke", "remove", "rescan", "stop"} {
		t.Run(action, func(t *testing.T) {
			a := localTestHost(t, filepath.Join(t.TempDir(), "plugins.json"), "")
			preview, err := a.PreviewLocalPlugin(name, encoded)
			if err != nil {
				t.Fatal(err)
			}
			list, err := a.InstallLocalPlugin(name, encoded)
			if err != nil || list[1].Local.Revision != preview.Local.Revision {
				t.Fatal(err, list)
			}
			id, rev := preview.ID, preview.Local.Revision
			if _, err := a.SetPluginPermission(id, localRunPermission, true); err != nil {
				t.Fatal(err)
			}
			if _, err := a.RunLocalPlugin(id, rev, "input"); err == nil {
				t.Fatal("grant enabled the tool")
			}
			if _, err := a.SetPluginEnabled(id, true); err != nil {
				t.Fatal(err)
			}
			// Obtain the actual execution context before changing permissions,
			// without depending on the scheduler to catch a short invocation.
			ctx, _, err := a.plugins.beginLocalRun(a.ctx, id, rev)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := a.RunLocalPlugin(id, rev, "input"); err == nil {
				t.Fatal("allowed concurrent invocation")
			}
			switch action {
			case "disable":
				_, err = a.SetPluginEnabled(id, false)
			case "revoke":
				_, err = a.SetPluginPermission(id, localRunPermission, false)
			case "remove":
				_, err = a.RemoveLocalPlugin(id, rev)
			case "rescan":
				if err := os.Remove(filepath.Join(a.plugins.local.dir, preview.Local.File)); err != nil {
					t.Fatal(err)
				}
				_, err = a.RescanLocalPlugins()
			case "stop":
				a.plugins.stopLive(a)
			}
			if err != nil || !errors.Is(ctx.Err(), context.Canceled) {
				t.Fatal("run not canceled", err, ctx.Err())
			}
		})
	}
}

func TestLocalPluginWasmContract(t *testing.T) {
	a := localTestHost(t, filepath.Join(t.TempDir(), "plugins.json"), "")
	if _, err := a.RunLocalPlugin("scratchpad", "", "input"); err == nil {
		t.Fatal("allowed execution of a bundled editor")
	}
	data := pluginExample(t, "resource-name.wasm")
	for _, text := range []string{
		"not a module",
		strings.Replace(data, "wasm.execute", "storage.read", 1),
		strings.Replace(data, "wasm-tool", "arbitrary", 1),
		strings.Replace(data, "kubikles.plugin", "kubikles.hidden", 1),
		strings.Replace(data, `"min":1`, `"min":2`, 1),
	} {
		if _, err := a.InstallLocalPlugin("test.wasm", base64.StdEncoding.EncodeToString([]byte(text))); err == nil {
			t.Fatal("accepted invalid or incompatible module")
		}
	}
	if _, err := a.PreviewLocalPlugin("test.wasm", "???"); err == nil {
		t.Fatal("accepted invalid encoding")
	}
	if _, err := a.PreviewLocalPlugin("test.json", `{"id":"pretend","api":{"min":1,"max":1},"contribution":{"kind":"wasm-tool","permissions":["wasm.execute"]}}`); err == nil {
		t.Fatal("accepted executable declaration without a module")
	}
}

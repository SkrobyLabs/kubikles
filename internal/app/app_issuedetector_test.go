package app

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
)

func newIssueDetectorApp(t *testing.T) *App {
	t.Helper()
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("XDG_CONFIG_HOME", root)
	t.Setenv("AppData", root)
	a := &App{ctx: context.Background()}
	a.plugins = loadPlugins(a, fstest.MapFS{}, filepath.Join(root, "plugins.json"), "", []bundledPlugin{issueDetectorPlugin})
	t.Cleanup(func() { a.plugins.stopLive(a) })
	return a
}

func TestIssueDetectorPluginLifecycle(t *testing.T) {
	a := newIssueDetectorApp(t)
	first := a.currentIssueDetector()
	if first == nil || first.ctx.Err() != nil || a.GetIssueRulesDir() == "" {
		t.Fatal("expected a running detector")
	}
	dir := a.GetIssueRulesDir()
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("activation created a rules directory: %v", err)
	}
	if rules := a.ListIssueRules(); len(rules) == 0 || len(a.ReloadIssueRules()) != len(rules) {
		t.Fatal("expected built-in rules")
	}
	if _, err := a.SetPluginEnabled(issueDetectorPlugin.id, false); err != nil {
		t.Fatal(err)
	}
	if first.ctx.Err() != context.Canceled || a.currentIssueDetector() != nil {
		t.Fatal("disabled detector retained a live session")
	}
	if len(a.ListIssueRules()) != 0 || len(a.ReloadIssueRules()) != 0 || a.GetIssueRulesDir() != "" {
		t.Fatal("disabled detector exposed rules")
	}
	if _, err := a.RunIssueScan(nil, nil, nil, true); err == nil || !strings.Contains(err.Error(), "disabled") {
		t.Fatalf("disabled scan returned %v", err)
	}
	if err := a.OpenIssueRulesDir(); err == nil {
		t.Fatal("disabled plugin opened a rules directory")
	}
	if _, err := a.SetPluginEnabled(issueDetectorPlugin.id, true); err != nil {
		t.Fatal(err)
	}
	second := a.currentIssueDetector()
	if second == nil || second.ctx.Err() != nil || second.engine() == first.engine() || a.GetIssueRulesDir() != dir {
		t.Fatal("expected a fresh session with the same rule location")
	}
	a.plugins.stopLive(a)
	if second.ctx.Err() != context.Canceled || !a.GetPlugins()[0].Enabled || a.GetPlugins()[0].Active {
		t.Fatal("shutdown must cancel work and retain the saved preference")
	}
}

func TestIssueDetectorPluginConcurrentSwitches(t *testing.T) {
	a := newIssueDetectorApp(t)
	var readers sync.WaitGroup
	for range 3 {
		readers.Add(1)
		go func() {
			defer readers.Done()
			for range 10 {
				a.ListIssueRules()
				a.GetIssueRulesDir()
				a.ReloadIssueRules()
			}
		}()
	}
	for range 5 {
		for _, enabled := range []bool{false, true} {
			if _, err := a.SetPluginEnabled(issueDetectorPlugin.id, enabled); err != nil {
				t.Error(err)
			}
		}
	}
	readers.Wait()
}

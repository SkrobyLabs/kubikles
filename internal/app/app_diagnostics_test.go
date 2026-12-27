package app

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func TestDiagnosticPluginsSwitchIndependently(t *testing.T) {
	catalog := []bundledPlugin{timelinePlugin, multiLogPlugin, resourceDiffPlugin, rbacPlugin}
	a := &App{}
	a.plugins = loadPlugins(a, fstest.MapFS{}, filepath.Join(t.TempDir(), "plugins.json"), "", catalog)
	// With no cluster client a call that gets past the plugin guard will
	// report a client error. No test needs access to a real cluster.
	calls := []struct {
		plugin bundledPlugin
		run    func() error
	}{
		{timelinePlugin, func() error { _, err := a.GetFlowTimeline("pod", "ns", "pod", 30, false); return err }},
		{multiLogPlugin, func() error { _, err := a.GetMultiPodLogs("ns", nil, nil, "", 1, 1); return err }},
		{resourceDiffPlugin, func() error { _, err := a.DiffResources("", "", "", "", "", "", "", "", nil); return err }},
		{resourceDiffPlugin, func() error { _, err := a.ListResourceNamesForContext("", "pod", "ns"); return err }},
		{rbacPlugin, func() error { _, err := a.CheckRBACAccess("User", "user", "", "get", "pods", "", "ns", ""); return err }},
	}
	for _, p := range catalog {
		if _, err := a.SetPluginEnabled(p.id, false); err != nil {
			t.Fatal(err)
		}
		for _, call := range calls {
			err := call.run()
			if err == nil || strings.Contains(err.Error(), "plugin is disabled") != (call.plugin.id == p.id) {
				t.Fatalf("disabled %s, called %s: %v", p.id, call.plugin.id, err)
			}
		}
		if _, err := a.SetPluginEnabled(p.id, true); err != nil {
			t.Fatal(err)
		}
		if !a.plugins.isActive(p.id) {
			t.Fatalf("failed to reactivate %s", p.id)
		}
	}
	if _, err := a.SetPluginPermission(timelinePlugin.id, timelineLogs, false); err != nil {
		t.Fatal(err)
	}
	if _, err := a.GetFlowTimeline("pod", "ns", "pod", 30, true); err == nil || !strings.Contains(err.Error(), timelineLogs) {
		t.Fatalf("log access accepted: %v", err)
	}
	if _, err := a.GetFlowTimeline("pod", "ns", "pod", 30, false); err == nil || !strings.Contains(err.Error(), "client") {
		t.Fatalf("events-only request denied: %v", err)
	}
}

// Use the actual startup catalog and preference path here. The UI tests
// simulate the bridge, so an omitted registration would otherwise go unnoticed.
func TestDiagnosticPluginCatalog(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("XDG_CONFIG_HOME", root)
	t.Setenv("AppData", root)
	t.Setenv("KUBIKLES_DISABLE_PLUGINS", "companion,ai,helm")
	desktop := &App{ctx: context.Background()}
	desktop.startPlugins(fstest.MapFS{})
	defer desktop.plugins.stopLive(desktop)

	byID := make(map[string]PluginStatus)
	for _, status := range desktop.GetPlugins() {
		if _, exists := byID[status.ID]; exists {
			t.Fatalf("duplicate plugin ID %s", status.ID)
		}
		byID[status.ID] = status
	}
	for _, id := range []string{"flow-timeline", "multi-log-viewer", "resource-diff", "rbac-checker", "issue-detector", "scratchpad", "embedded-browser", "pod-files", "ingress-forwarding", "prometheus", "victoriametrics"} {
		status := byID[id]
		if !status.Active || !status.Enabled || !status.Live || status.APIVersion != 1 || status.ReadOnlyReason != "" {
			t.Fatalf("missing or inactive diagnostic %s: %+v", id, status)
		}
	}
	if !byID["flow-timeline"].Permissions["timeline.logs"] || !byID["embedded-browser"].Permissions["browser.sendText"] {
		t.Fatal("existing users should keep the original capabilities by default")
	}
	if _, err := desktop.SetPluginPermission("flow-timeline", "timeline.logs", false); err != nil {
		t.Fatal(err)
	}
	if _, err := desktop.SetPluginEnabled("issue-detector", false); err != nil {
		t.Fatal(err)
	}

	server := &App{ctx: context.Background()}
	server.startPlugins(nil)
	defer server.plugins.stopLive(server)
	if server.currentIssueDetector() != nil || server.plugins.isActive("issue-detector") {
		t.Fatal("server started the disabled Issue Detector")
	}
	if _, err := server.GetFlowTimeline("pod", "ns", "pod", 10, true); err == nil || !strings.Contains(err.Error(), "timeline.logs") {
		t.Fatalf("server did not enforce saved permission: %v", err)
	}
	if _, err := server.SetPluginEnabled("issue-detector", true); err == nil {
		t.Fatal("browser client changed server policy")
	}
}

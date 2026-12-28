package app

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"
	"time"
)

func TestFirstPluginReadWaitsForDesktopStartup(t *testing.T) {
	app := &App{}
	app.pluginStartup.Add(1)
	started := make(chan struct{})
	result := make(chan []PluginStatus, 1)
	go func() {
		close(started)
		result <- app.GetPlugins()
	}()
	<-started
	select {
	case got := <-result:
		t.Fatalf("webview received a list before startup completed: %v", got)
	case <-time.After(25 * time.Millisecond):
	}

	app.plugins = &pluginHost{statuses: []PluginStatus{{ID: "ai", Active: true}}}
	app.pluginStartup.Done()
	select {
	case got := <-result:
		if len(got) != 1 || got[0].ID != "ai" || !got[0].Active {
			t.Fatalf("first plugin list = %v", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("webview did not receive the startup plugin list")
	}
}

func TestPluginStartupAndPreferences(t *testing.T) {
	starts, stops := 0, 0
	catalog := []bundledPlugin{{id: "sample", start: func(*App, fs.FS) pluginHooks {
		starts++
		return pluginHooks{stop: func(context.Context) { stops++ }}
	}}}
	path := filepath.Join(t.TempDir(), "kubikles", "plugins.json")
	launch := func() *App {
		a := &App{}
		a.plugins = loadPlugins(a, fstest.MapFS{}, path, "", catalog)
		return a
	}
	a := launch()
	if a.GetPlugins()[0].Live || !a.GetPlugins()[0].Active || starts != 1 {
		t.Fatal("bundled plugin should be active by default")
	}
	if _, err := a.SetPluginEnabled("unknown", false); err == nil {
		t.Fatal("unknown plugin accepted")
	}
	pending, err := a.SetPluginEnabled("sample", false)
	if err != nil || !pending[0].Active || pending[0].Enabled {
		t.Fatalf("unexpected pending status %v, %v", pending, err)
	}
	pending[0].Enabled = true
	if a.GetPlugins()[0].Enabled {
		t.Fatal("caller modified the host through the returned slice")
	}
	a.shutdown(context.Background())
	a = launch()
	if a.GetPlugins()[0].Active || starts != 1 {
		t.Fatal("disabled plugin ran after restart")
	}
	if _, err := a.SetPluginEnabled("sample", true); err != nil {
		t.Fatal(err)
	}
	a.shutdown(context.Background())
	a = launch()
	if !a.GetPlugins()[0].Active || starts != 2 || stops != 1 {
		t.Fatal("plugin did not start after re-enabling")
	}
}

func TestPluginPreferenceRestrictions(t *testing.T) {
	catalog := []bundledPlugin{
		{id: "sample", start: func(*App, fs.FS) pluginHooks { return pluginHooks{} }},
		{id: "native", desktopOnly: true, start: func(*App, fs.FS) pluginHooks { return pluginHooks{} }},
	}
	path := filepath.Join(t.TempDir(), "plugins.json")
	for _, disabled := range []string{"all", "sample, native"} {
		a := &App{}
		a.plugins = loadPlugins(a, fstest.MapFS{}, path, disabled, catalog)
		if len(a.plugins.hooks) != 0 || len(a.GetPlugins()) != 2 {
			t.Fatalf("override %q did not suppress startup", disabled)
		}
		if _, err := a.SetPluginEnabled("sample", true); err == nil {
			t.Fatal("desktop may not override the process policy")
		}
	}
	srv := &App{}
	srv.plugins = loadPlugins(srv, nil, path, "", catalog)
	if got := srv.GetPlugins(); len(got) != 1 || got[0].ID != "sample" || !got[0].Active || got[0].ReadOnlyReason == "" {
		t.Fatalf("invalid server catalog: %+v", got)
	}
	if _, err := srv.SetPluginEnabled("sample", false); err == nil {
		t.Fatal("server changed plugin preferences")
	}
	if _, err := NewAppMethodCaller(srv).CallMethod("SetPluginEnabled", nil); err == nil || err.Error() != `method "SetPluginEnabled" not found` {
		t.Fatalf("preferences exposed in HTTP dispatcher: %v", err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("a read-only operation wrote plugin preferences")
	}
}

func TestPluginPreferenceErrors(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	catalog := []bundledPlugin{{id: "sample", start: func(*App, fs.FS) pluginHooks { return pluginHooks{} }}}
	a := &App{}
	a.plugins = loadPlugins(a, fstest.MapFS{}, path, "", catalog)
	a.plugins.path = filepath.Join(path, "plugins.json")
	if err := os.WriteFile(path, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginEnabled("sample", false); err == nil || !a.GetPlugins()[0].Enabled {
		t.Fatal("failed save changed the pending state")
	}
	a.plugins = loadPlugins(a, fstest.MapFS{}, path, "", catalog)
	if got := a.GetPlugins()[0]; got.Active || got.ReadOnlyReason == "" || len(a.plugins.hooks) != 0 {
		t.Fatalf("broken preferences must fail closed: %+v", got)
	}
	if _, err := a.SetPluginEnabled("sample", true); err == nil {
		t.Fatal("broken preferences were overwritten")
	}
}

func TestPluginPermissions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	catalog := []bundledPlugin{
		{id: "sample", permissions: map[string]bool{"copy": true, "save": false}},
		{id: "other", permissions: map[string]bool{"copy": true}},
	}
	launch := func(desktop bool, disabled string) *App {
		a := &App{}
		var assets fs.FS
		if desktop {
			assets = fstest.MapFS{}
		}
		a.plugins = loadPlugins(a, assets, path, disabled, catalog)
		return a
	}
	a := launch(true, "")
	for _, invalid := range [][2]string{{"other", "save"}, {"unknown", "copy"}, {"sample", "new"}} {
		if _, err := a.SetPluginPermission(invalid[0], invalid[1], true); err == nil {
			t.Fatalf("accepted %v", invalid)
		}
	}
	if _, err := a.SetPluginEnabled("sample", false); err != nil {
		t.Fatal(err)
	}
	got, err := a.SetPluginPermission("sample", "copy", false)
	if err != nil || got[0].Active || got[0].Permissions["copy"] || !got[1].Permissions["copy"] {
		t.Fatalf("permission affected activation or another plugin: %+v %v", got, err)
	}
	got[0].Permissions["copy"] = true
	if a.GetPlugins()[0].Permissions["copy"] {
		t.Fatal("modified an internal permission through the status snapshot")
	}
	if _, err := a.SetPluginEnabled("sample", true); err != nil {
		t.Fatal(err)
	}
	for _, other := range []*App{launch(false, ""), launch(true, "sample")} {
		if other.GetPlugins()[0].Permissions["copy"] {
			t.Fatal("lost denial across launch")
		}
		if _, err := other.SetPluginPermission("sample", "copy", true); err == nil {
			t.Fatal("read-only host changed permissions")
		}
	}
	if _, err := NewAppMethodCaller(a).CallMethod("SetPluginPermission", nil); err == nil || err.Error() != `method "SetPluginPermission" not found` {
		t.Fatalf("permission exposed in HTTP dispatcher: %v", err)
	}
	a.plugins.path = filepath.Join(path, "invalid")
	if _, err := a.SetPluginPermission("sample", "copy", true); err == nil || a.GetPlugins()[0].Permissions["copy"] {
		t.Fatal("failed save granted access")
	}
	if _, err := a.SetPluginEnabled("sample", false); err == nil || !a.GetPlugins()[0].Active {
		t.Fatal("failed save deactivated plugin")
	}
}

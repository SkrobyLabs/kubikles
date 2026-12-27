package app

import (
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"testing/fstest"

	"kubikles/pkg/helm"
)

func TestDisabledHelmPlugin(t *testing.T) {
	a := &App{}
	a.plugins = loadPlugins(a, fstest.MapFS{}, filepath.Join(t.TempDir(), "plugins.json"), "helm", []bundledPlugin{helmPlugin})
	if a.helmClient != nil || a.IsHelmAvailable() || a.GetPlugins()[0].Active {
		t.Fatal("disabled Helm initialized a client")
	}

	// Include chart and registry bindings whose names do not start with Helm.
	target := reflect.ValueOf(a)
	for i := 0; i < target.NumMethod(); i++ {
		name := target.Type().Method(i).Name
		if name == "IsHelmAvailable" || !(strings.Contains(name, "Helm") || strings.Contains(name, "OCI") ||
			strings.Contains(name, "Chart") || name == "LoginACRWithAzureCLI") {
			continue
		}
		t.Run(name, func(t *testing.T) {
			method := target.Method(i)
			args := make([]reflect.Value, method.Type().NumIn())
			for j := range args {
				args[j] = reflect.Zero(method.Type().In(j))
			}
			results := method.Call(args)
			if err := results[len(results)-1].Interface(); err != helm.ErrHelmNotAvailable {
				t.Fatalf("disabled Helm returned %v", err)
			}
		})
	}
}

func TestHelmPluginAvailability(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	t.Setenv("HOME", dir)
	launch := func() *App {
		a := &App{}
		a.plugins = loadPlugins(a, nil, filepath.Join(dir, "plugins.json"), "", []bundledPlugin{helmPlugin})
		return a
	}
	// SDK builds work with no CLI. Lite builds report the missing prerequisite
	// without changing the saved preference or exposing broken pages.
	a := launch()
	status := a.GetPlugins()[0]
	available := helm.NewClient().IsAvailable()
	if !status.Enabled || status.Active != available || a.IsHelmAvailable() != available || (status.UnavailableReason != "") == available {
		t.Fatalf("inconsistent availability: %+v", status)
	}

	name := "helm"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	// The CLI client only looks up the executable. Startup must not execute it.
	if err := os.WriteFile(filepath.Join(dir, name), nil, 0700); err != nil {
		t.Fatal(err)
	}
	a = launch()
	if !a.GetPlugins()[0].Active || !a.IsHelmAvailable() {
		t.Fatal("Helm did not activate with an available client")
	}
}

func TestHelmLiveSwitch(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	t.Setenv("HOME", dir)
	path := filepath.Join(dir, "plugins.json")
	a := &App{}
	a.plugins = loadPlugins(a, fstest.MapFS{}, path, "", []bundledPlugin{helmPlugin})
	if !a.GetPlugins()[0].Live {
		t.Fatal("Helm requires a restart")
	}
	if _, err := a.SetPluginEnabled("helm", false); err != nil {
		t.Fatal(err)
	}
	if a.IsHelmAvailable() || a.GetPlugins()[0].UnavailableReason != "" {
		t.Fatal("disabled client retained or missing executable still reported")
	}
	if _, err := a.ListHelmReleases(nil); err != helm.ErrHelmNotAvailable {
		t.Fatalf("disabled release list: %v", err)
	}
	name := "helm"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if err := os.WriteFile(filepath.Join(dir, name), nil, 0700); err != nil {
		t.Fatal(err)
	}
	status, err := a.SetPluginEnabled("helm", true)
	if err != nil || !status[0].Active || !a.IsHelmAvailable() {
		t.Fatalf("Helm did not recheck availability: %+v, %v", status, err)
	}

	// A reader must always see either a complete client or a disabled plugin.
	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 1000; i++ {
			if c := a.currentHelmClient(); c != nil && !c.IsAvailable() {
				t.Error("unexpected unavailable client")
				return
			}
		}
	}()
	for i := 0; i < 10; i++ {
		if _, err := a.SetPluginEnabled("helm", i%2 != 0); err != nil {
			t.Fatal(err)
		}
	}
	<-done
}

func TestHelmReleasePermission(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	t.Setenv("HOME", dir)
	name := "helm"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if err := os.WriteFile(filepath.Join(dir, name), nil, 0700); err != nil {
		t.Fatal(err)
	}
	a := &App{}
	path := filepath.Join(dir, "plugins.json")
	a.plugins = loadPlugins(a, fstest.MapFS{}, path, "", []bundledPlugin{helmPlugin})
	if _, err := a.helmReleaseWriter(); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginPermission("helm", helmWriteReleases, false); err != nil {
		t.Fatal(err)
	}
	srv := &App{}
	srv.plugins = loadPlugins(srv, nil, path, "", []bundledPlugin{helmPlugin})
	for _, target := range []*App{a, srv} {
		if !target.IsHelmAvailable() {
			t.Fatal("release reads disabled")
		}
		for _, err := range []error{
			target.UninstallHelmRelease("default", "release"),
			target.RollbackHelmRelease("default", "release", 1),
			target.UpgradeHelmRelease("default", "release", helm.UpgradeOptions{}),
			target.ForceHelmReleaseStatus("default", "release", "deployed"),
		} {
			if err != errHelmWriteDenied {
				t.Fatalf("expected release permission denial, got %v", err)
			}
		}
	}
	if _, err := a.SetPluginPermission("helm", helmWriteReleases, true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.helmReleaseWriter(); err != nil {
		t.Fatal(err)
	}
}

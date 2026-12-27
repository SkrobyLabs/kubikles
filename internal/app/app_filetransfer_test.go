package app

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"

	"kubikles/pkg/k8s"

	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

func TestPodFilesPluginOperations(t *testing.T) {
	a := &App{}
	path := filepath.Join(t.TempDir(), "plugins.json")
	catalog := []bundledPlugin{podFilesPlugin}
	a.plugins = loadPlugins(a, fstest.MapFS{}, path, "", catalog)
	// No Kubernetes client or native runtime. Only authorized operations
	// should ever reach the client check, even via a stale UI callback.
	ops := []struct {
		name, permission string
		native           bool
		call             func() error
	}{
		{"list", "", false, func() error { _, err := a.ListPodFiles("ns", "pod", "app", "/"); return err }},
		{"download", podFilesDownload, true, func() error { return a.DownloadPodFile("ns", "pod", "app", "/a") }},
		{"archive", podFilesDownload, true, func() error { return a.DownloadPodFolder("ns", "pod", "app", "/dir") }},
		{"batch", podFilesDownload, true, func() error { return a.DownloadPodFiles("ns", "pod", "app", "/", []string{"a", "b"}) }},
		{"upload", podFilesWrite, true, func() error { return a.UploadToPod("ns", "pod", "app", "/") }},
		{"drop", podFilesWrite, true, func() error { return a.UploadFileToPod("ns", "pod", "app", "local", "/") }},
		{"mkdir", podFilesWrite, false, func() error { return a.CreatePodDirectory("ns", "pod", "app", "/a") }},
		{"delete", podFilesWrite, false, func() error { return a.DeletePodFile("ns", "pod", "app", "/a") }},
	}
	check := func(disabled bool, revoked string, desktop bool) {
		t.Helper()
		for _, op := range ops {
			want := "client not initialized"
			switch {
			case disabled:
				want = "Pod Files plugin is disabled"
			case revoked != "" && revoked == op.permission:
				want = revoked
			case !desktop && op.native:
				want = "require the desktop"
			}
			if err := op.call(); err == nil || !strings.Contains(err.Error(), want) {
				t.Fatalf("%s returned %v, want %q", op.name, err, want)
			}
		}
	}
	check(false, "", true)
	for _, key := range []string{podFilesDownload, podFilesWrite, podFilesHelper} {
		if _, err := a.SetPluginPermission(podFilesPlugin.id, key, false); err != nil {
			t.Fatal(err)
		}
		check(false, key, true)
		if _, err := a.SetPluginPermission(podFilesPlugin.id, key, true); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := a.SetPluginEnabled(podFilesPlugin.id, false); err != nil {
		t.Fatal(err)
	}
	check(true, "", true)
	if _, err := a.SetPluginEnabled(podFilesPlugin.id, true); err != nil {
		t.Fatal(err)
	}
	check(false, "", true)
	a.plugins = loadPlugins(a, nil, path, "", catalog)
	check(false, "", false)
	a.plugins = loadPlugins(a, nil, path, podFilesPlugin.id, catalog)
	check(true, "", false)
}

func TestPodFilesNoHelperDoesNotProbeOrPatch(t *testing.T) {
	// Denial of the exec probe must not trigger any pod lookups or patches.
	// With the grant revoked, even the probe must disappear.
	var probes atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/api/v1/namespaces/ns/pods/pod/exec" && r.URL.Query().Get("command") == "sh" {
			probes.Add(1)
		} else {
			t.Errorf("unexpected pod request %s %s", r.Method, r.URL)
		}
		http.Error(w, "denied", http.StatusForbidden)
	}))
	defer srv.Close()
	root := t.TempDir()
	t.Setenv("HOME", root)
	cfg := clientcmdapi.NewConfig()
	cfg.Contexts["test"] = &clientcmdapi.Context{Cluster: "test"}
	cfg.Clusters["test"] = &clientcmdapi.Cluster{Server: srv.URL}
	configPath := filepath.Join(root, "config")
	if err := clientcmd.WriteToFile(*cfg, configPath); err != nil {
		t.Fatal(err)
	}
	client, err := k8s.NewClientForContext("test", []string{configPath})
	if err != nil {
		t.Fatal(err)
	}
	a := &App{ctx: t.Context(), k8sClient: client}
	path := filepath.Join(root, "plugins.json")
	catalog := []bundledPlugin{podFilesPlugin}
	a.plugins = loadPlugins(a, fstest.MapFS{}, path, "", catalog)
	if _, err := a.podFileTarget("ns", "pod", "app", podFilesDownload, "previous-cluster"); err == nil || !strings.Contains(err.Error(), "context changed") {
		t.Fatalf("stale picker reached helper: %v", err)
	}
	if _, err := a.podFileTarget("ns", "pod", "app", "", ""); err != nil || probes.Load() != 1 {
		t.Fatalf("expected a single probe on the current cluster, got %d, %v", probes.Load(), err)
	}
	if _, err := a.SetPluginPermission(podFilesPlugin.id, podFilesHelper, false); err != nil {
		t.Fatal(err)
	}
	for _, permission := range []string{"", podFilesDownload, podFilesWrite} {
		got, err := a.podFileTarget("ns", "pod", "app", permission, "")
		if err != nil || got == nil {
			t.Fatalf("%s selected %v, %v", permission, got, err)
		}
	}
	a.plugins = loadPlugins(a, nil, path, "", catalog)
	if got, err := a.podFileTarget("ns", "pod", "app", "", ""); err != nil || got == nil {
		t.Fatalf("saved helper permission not respected: %v, %v", got, err)
	}
	if probes.Load() != 1 {
		t.Fatalf("revoked helper access still probed the container, got %d requests", probes.Load())
	}
}

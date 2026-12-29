//go:build !headless

package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"kubikles/pkg/bulk"
	"kubikles/pkg/events"
	"kubikles/pkg/k8s"

	"github.com/wailsapp/wails/v3/pkg/application"
	v1 "k8s.io/api/core/v1"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

func windowCaller(window *application.WebviewWindow) context.Context {
	return context.WithValue(context.Background(), application.WindowKey, window)
}

// Exercise the real client, dispatcher, bulk middleware and lifecycle. Only
// the native presentation of the webview is replaced in this test.
func testContextWindows(t *testing.T, pods http.HandlerFunc) *ContextWindows {
	t.Helper()
	dir := t.TempDir()
	for _, key := range []string{"HOME", "USERPROFILE", "APPDATA", "XDG_CONFIG_HOME"} {
		t.Setenv(key, dir)
	}
	t.Setenv("KUBIKLES_DISABLE_BULK", "")
	if err := os.MkdirAll(filepath.Join(dir, ".kube"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"first", "second", "third"} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			if r.URL.Path == "/api/v1/pods" && pods != nil {
				pods(w, r)
				return
			}
			if r.URL.Path == "/api/v1/namespaces" {
				fmt.Fprintf(w, `{"apiVersion":"v1","kind":"NamespaceList","items":[{"metadata":{"name":%q}}]}`, name)
				return
			}
			fmt.Fprint(w, "{}")
		}))
		t.Cleanup(server.Close)
		config := clientcmdapi.NewConfig()
		config.CurrentContext = name
		config.Contexts[name] = &clientcmdapi.Context{Cluster: name, AuthInfo: name}
		config.Clusters[name] = &clientcmdapi.Cluster{Server: server.URL}
		config.AuthInfos[name] = &clientcmdapi.AuthInfo{}
		path := filepath.Join(dir, name)
		if name == "first" {
			path = filepath.Join(dir, ".kube", "config")
		}
		if err := clientcmd.WriteToFile(*config, path); err != nil {
			t.Fatal(err)
		}
	}
	app := NewApp()
	if err := app.k8sInitError; err != nil {
		t.Fatal(err)
	}
	app.SetExtraKubeconfigPaths([]string{filepath.Join(dir, "second"), filepath.Join(dir, "third")})
	app.startup(t.Context(), &events.NoopEmitter{})
	assets := fstest.MapFS{"frontend/dist/companion/index.html": &fstest.MapFile{Data: []byte("shell")}}
	app.plugins = loadPlugins(app, assets, filepath.Join(dir, "plugins.json"), "", []bundledPlugin{
		companionPlugin, certificatePlugin, issueDetectorPlugin,
	})
	w := &ContextWindows{
		app: app, main: application.NewWindow(application.WebviewWindowOptions{}),
		children: make(map[*application.WebviewWindow]*contextWindow),
		tools:    func(*application.WebviewWindow) *desktopTools { return &desktopTools{} },
		show:     func(*application.WebviewWindow) {},
	}
	app.desktop = &desktopTools{hasContextWindow: w.hasContext}
	t.Cleanup(func() {
		w.shutdown()
		app.shutdown(context.Background())
	})
	return w
}

func TestContextWindowsIsolateClientsEventsAndBulk(t *testing.T) {
	w := testContextWindows(t, nil)
	main := windowCaller(w.main)
	if tab, err := w.Current(main); tab != nil || err != nil {
		t.Fatalf("main window = %v, %v", tab, err)
	}
	if _, err := w.Current(context.Background()); !errors.Is(err, errWindowClosed) {
		t.Fatal("unknown caller could default to the main workspace")
	}
	if err := w.Open(main, WindowTab{Context: "missing", View: "pods"}); err == nil || len(w.List()) != 0 {
		t.Fatal("failed open published a context window")
	}
	handler := w.bulkHandler()
	read := func(token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, bulk.Base+"/call/ListNamespaces", nil)
		req.Header.Set(bulk.HeaderMarker, "1")
		req.Header.Set(bulk.HeaderToken, token)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res
	}
	for _, name := range []string{"second", "third"} {
		tab := WindowTab{Context: name, View: "pods"}
		if err := w.Open(main, tab); err != nil {
			t.Fatal(err)
		}
		child := w.findLocked(name)
		ctx := windowCaller(child.window)
		if got, err := w.Current(ctx); err != nil || *got != tab {
			t.Fatalf("child window = %v, %v", got, err)
		}
		if child.app.store == w.app.store || child.app.views == w.app.views || child.app.watcherManager == w.app.watcherManager ||
			child.app.terminalManager == w.app.terminalManager || child.app.issueDetector == w.app.issueDetector {
			t.Fatal("window reused mutable session state")
		}
		if child.app.portForwardManager != w.app.portForwardManager || child.app.themeManager != w.app.themeManager {
			t.Fatal("duplicated a process-wide manager")
		}
		got, err := w.Call(ctx, "ListNamespaces", []json.RawMessage{json.RawMessage(`"same-request-id"`)})
		if err != nil || len(got.([]v1.Namespace)) != 1 || got.([]v1.Namespace)[0].Name != name {
			t.Fatalf("%s read returned %v, %v", name, got, err)
		}
		for _, method := range []string{"SwitchContext", "UpdateContextDetail", "EnableCompanion", "SetPluginEnabled"} {
			if _, err := w.Call(ctx, method, nil); err == nil {
				t.Errorf("detached window could call %s", method)
			}
		}
		if w.app.SwitchContext(name) == nil || w.app.DeleteContext(name) == nil || w.app.RenameContext(name, "renamed") == nil {
			t.Fatal("main window could take over or change a detached context")
		}
	}
	if err := w.Redock(windowCaller(w.findLocked("third").window), "second"); err == nil {
		t.Fatal("a window could close a sibling")
	}
	for name, app := range map[string]*App{"first": w.app, "second": w.findLocked("second").app, "third": w.findLocked("third").app} {
		res := read(app.GetBulkInfo().Token)
		if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), `"name":"`+name+`"`) {
			t.Fatalf("%s bulk read returned %d: %s", name, res.Code, res.Body)
		}
	}
	child := w.findLocked("second")
	ctx := windowCaller(child.window)
	token := child.app.GetBulkInfo().Token
	var closed []any
	w.app.emitter = events.EmitterFunc(func(name string, args ...any) {
		if name == "context-window:closed" {
			if closed != nil {
				t.Fatal("duplicate close event")
			}
			closed = args
		}
	})
	watch, cancel := context.WithCancel(t.Context())
	child.app.watcherManager.watchers["test"] = &ResourceWatcher{Cancel: cancel}
	stream, stop := context.WithCancel(t.Context())
	child.app.logStreams["test"] = stop
	if err := w.UpdateView(ctx, "deployments", false); err != nil {
		t.Fatal(err)
	}
	if err := w.Redock(ctx, "second"); err != nil {
		t.Fatal(err)
	}
	w.release(child.window)
	w.release(child.window)
	if len(closed) != 2 || closed[0] != (WindowTab{Context: "second", View: "deployments"}) || closed[1] != true {
		t.Fatalf("returned tab = %v", closed)
	}
	if watch.Err() == nil || stream.Err() == nil || child.app.ctx.Err() == nil {
		t.Fatal("closing window retained a watcher, stream or session")
	}
	if res := read(token); res.Code != http.StatusForbidden {
		t.Fatalf("stale token got %d", res.Code)
	}
	if _, err := w.Call(ctx, "GetCurrentContext", nil); !errors.Is(err, errWindowClosed) {
		t.Fatal("closed window retained access")
	}
	if w.app.GetCurrentContext() != "first" || !w.hasContext("third") || w.findLocked("third").app.ctx.Err() != nil {
		t.Fatal("closing a window affected another client")
	}
	if err := w.app.SwitchContext("second"); err != nil {
		t.Fatal(err)
	}
	w.app.k8sClient.WaitForWarmup()
}

func TestContextWindowRedockProtectsDrafts(t *testing.T) {
	w := testContextWindows(t, nil)
	main := windowCaller(w.main)
	if err := w.Open(main, WindowTab{Context: "second", View: "pods"}); err != nil {
		t.Fatal(err)
	}
	child := w.findLocked("second")
	if err := w.UpdateView(windowCaller(child.window), "pods", true); err != nil {
		t.Fatal(err)
	}
	if err := w.Redock(main, "second"); err != nil {
		t.Fatal(err)
	}
	discard := false
	child.app.desktop.confirm = func(_, message, action string) bool {
		if !strings.Contains(message, "second") || action != "Discard and close" {
			t.Fatal("expected to identify the context and explain the destructive action")
		}
		return discard
	}
	if w.allowClose(child.window) || child.activate || child.app.ctx.Err() != nil {
		t.Fatal("cancelling redock must leave the editor open and clear the pending activation")
	}
	discard = true
	if !w.allowClose(child.window) {
		t.Fatal("confirmed discard did not allow the window to close")
	}
}

func TestContextWindowCloseCancelsPendingRequests(t *testing.T) {
	reads := make(chan context.Context, 2)
	w := testContextWindows(t, func(_ http.ResponseWriter, r *http.Request) {
		reads <- r.Context()
		select {
		case <-r.Context().Done():
		case <-t.Context().Done():
		}
	})
	if err := w.Open(windowCaller(w.main), WindowTab{Context: "second", View: "pods"}); err != nil {
		t.Fatal(err)
	}
	child := w.findLocked("second")
	metric, _ := child.app.metricsRequestManager.StartRequest("metric")
	main, seq := w.app.listRequestManager.StartRequest("pods")
	defer w.app.listRequestManager.CompleteRequest("pods", seq)

	// One binding with a request ID, one bulk read using the client timeout.
	var calls sync.WaitGroup
	calls.Go(func() {
		_, _ = w.Call(windowCaller(child.window), "ListPods", []json.RawMessage{json.RawMessage(`"pods"`), json.RawMessage(`""`)})
	})
	calls.Go(func() {
		req := httptest.NewRequest(http.MethodGet, bulk.Base+"/call/ListPods", nil)
		req.Header.Set(bulk.HeaderMarker, "1")
		req.Header.Set(bulk.HeaderToken, child.app.GetBulkInfo().Token)
		w.bulkHandler().ServeHTTP(httptest.NewRecorder(), req)
	})
	deadline := time.After(5 * time.Second)
	pending := []context.Context{metric}
	for range 2 {
		select {
		case read := <-reads:
			pending = append(pending, read)
		case <-deadline:
			t.Fatal("both pod requests should reach the cluster")
		}
	}
	w.release(child.window)
	for _, request := range pending {
		select {
		case <-request.Done():
		case <-deadline:
			t.Fatal("request outlived the closed window")
		}
	}
	calls.Wait()
	if child.users.Load() != 0 || main.Err() != nil {
		t.Fatal("window cleanup retained the child or cancelled the main request")
	}
}

func TestContextWindowsLeaveCompanionRunningOnce(t *testing.T) {
	w := testContextWindows(t, nil)
	config := companionTestConfig(t)
	if err := w.app.EnableCompanion(config); err != nil {
		t.Fatal(err)
	}
	service := w.app.companionService
	before := service.Status()
	if !before.Enabled || before.DesktopContext != "first" {
		t.Fatalf("expected a running Companion on first, got %+v", before)
	}
	starts := 0
	w.show = func(*application.WebviewWindow) { starts++ }
	main := windowCaller(w.main)
	var wg sync.WaitGroup
	for range 5 {
		wg.Go(func() {
			if err := w.Open(main, WindowTab{Context: "second", View: "pods"}); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if starts != 1 || len(w.List()) != 1 {
		t.Fatalf("duplicate window launches: %d", starts)
	}
	child := w.findLocked("second")
	if child.app.companionService != nil || child.app.companionTrust != nil || slices.ContainsFunc(child.app.GetPlugins(), func(p PluginStatus) bool { return p.ID == "companion" }) {
		t.Fatal("Companion was initialized a second time")
	}
	if _, err := w.app.SetPluginEnabled(certificatePlugin.id, false); err != nil || child.app.plugins.isActive(certificatePlugin.id) {
		t.Fatal("live plugin changes were not shared", err)
	}
	w.release(child.window)
	if w.app.companionService != service || service.Status() != before {
		t.Fatalf("opening/closing a context affected Companion: %+v", service.Status())
	}
	if _, err := w.app.CreateCompanionInvitation(); err != nil {
		t.Fatalf("original listener no longer accepting pairings: %v", err)
	}
	if err := w.app.DisableCompanion(); err != nil {
		t.Fatal(err)
	}
	if err := w.Open(main, WindowTab{Context: "second", View: "nodes"}); err != nil {
		t.Fatal(err)
	}
	if service.Status().Enabled {
		t.Fatal("opening a context enabled Companion")
	}
}

func TestContextWindowMetricsPreferences(t *testing.T) {
	w := testContextWindows(t, nil)
	if err := w.Open(windowCaller(w.main), WindowTab{Context: "second", View: "nodes"}); err != nil {
		t.Fatal(err)
	}
	child := w.findLocked("second")
	second, err := child.app.metricSession("second")
	if err != nil {
		t.Fatal(err)
	}
	first, err := w.app.metricSession("first")
	if err != nil {
		t.Fatal(err)
	}
	second.resolver.mu.Lock()
	pref := second.prefs
	pref.History = &k8s.MetricEndpoint{Backend: k8s.Prometheus, Namespace: "ops", Service: "metrics", Port: 9090}
	err = second.resolver.save("second", pref)
	second.resolver.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if first.valid() != nil {
		t.Fatal("saving preferences in another window invalidated the main query")
	}
	w.release(child.window)
	if err := w.app.SwitchContext("second"); err != nil {
		t.Fatal(err)
	}
	w.app.k8sClient.WaitForWarmup()
	restored, err := w.app.metricSession("second")
	if err != nil || restored.prefs.History == nil || *restored.prefs.History != *pref.History {
		t.Fatalf("redock lost the child's metrics selection: %v", err)
	}
	var disk metricResolver
	if err := disk.load(w.app.prometheusConfigPath); err != nil || len(disk.prefs) != 2 {
		t.Fatalf("expected both contexts' settings on disk: %v, %v", disk.prefs, err)
	}
}

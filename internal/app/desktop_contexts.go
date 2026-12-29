//go:build !headless

package app

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"sync/atomic"

	"kubikles/pkg/bulk"
	"kubikles/pkg/events"

	"github.com/wailsapp/wails/v3/pkg/application"
	wailevents "github.com/wailsapp/wails/v3/pkg/events"
)

// WindowTab is the state that travels with a context tab. Namespace selection
// is already saved by context. Credentials and resource contents stay out of it.
type WindowTab struct {
	Context string `json:"context"`
	View    string `json:"view"`
}

type contextWindow struct {
	tab        WindowTab
	window     *application.WebviewWindow
	app        *App
	bulk       http.Handler
	cancel     context.CancelFunc
	activate   bool
	hasDraft   bool
	confirming bool
	ready      atomic.Bool
	users      atomic.Int32 // registry plus in-flight bindings and bulk reads
}

// ContextWindows is a native-only service. A detached webview is bound to
// exactly one workspace by Wails' caller identity, never by a URL parameter
// or a context name supplied with a resource operation.
type ContextWindows struct {
	app     *App
	main    *application.WebviewWindow
	options application.WebviewWindowOptions
	show    func(*application.WebviewWindow)
	tools   func(*application.WebviewWindow) *desktopTools

	openMu   sync.Mutex
	mu       sync.Mutex
	closed   bool
	children map[*application.WebviewWindow]*contextWindow
}

var errWindowClosed = errors.New("context window is no longer open")

func callerWindow(ctx context.Context) *application.WebviewWindow {
	window, _ := ctx.Value(application.WindowKey).(*application.WebviewWindow)
	return window
}

// Current runs before the React tree or any App binding is used. Only the
// main window receives nil. Never default an unknown caller to the main client.
func (w *ContextWindows) Current(ctx context.Context) (*WindowTab, error) {
	caller := callerWindow(ctx)
	w.mu.Lock()
	defer w.mu.Unlock()
	if caller == w.main && caller != nil && !w.closed {
		return nil, nil
	}
	if child := w.children[caller]; child != nil {
		child.ready.Store(true)
		tab := child.tab
		return &tab, nil
	}
	return nil, errWindowClosed
}

func (w *ContextWindows) List() []WindowTab {
	w.mu.Lock()
	defer w.mu.Unlock()
	tabs := make([]WindowTab, 0, len(w.children))
	for _, child := range w.children {
		tabs = append(tabs, child.tab)
	}
	return tabs
}

func (w *ContextWindows) findLocked(name string) *contextWindow {
	for _, child := range w.children {
		if child.tab.Context == name {
			return child
		}
	}
	return nil
}

func (w *ContextWindows) hasContext(name string) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.findLocked(name) != nil
}

func focusWindow(window *application.WebviewWindow) {
	if window.IsMinimised() {
		window.UnMinimise()
	}
	window.Focus()
}

// Open focuses an existing window for the context. Only publish a new one
// after its client has loaded successfully, before the webview can call Go.
func (w *ContextWindows) Open(ctx context.Context, tab WindowTab) error {
	if callerWindow(ctx) != w.main || w.main == nil {
		return errors.New("open additional contexts from the main window")
	}
	if tab.Context == "" || tab.View == "" || w.app.k8sClient == nil {
		return errors.New("select a Kubernetes context and view")
	}
	w.openMu.Lock()
	defer w.openMu.Unlock()
	w.mu.Lock()
	existing, closed := w.findLocked(tab.Context), w.closed
	w.mu.Unlock()
	if closed {
		return errWindowClosed
	}
	if existing != nil {
		focusWindow(existing.window)
		return nil
	}

	lifetime, cancel := context.WithCancel(w.app.ctx)
	client, err := w.app.k8sClient.NewContextClient(lifetime, tab.Context)
	if err != nil {
		cancel()
		return err
	}
	options := w.options
	options.Title = tab.Context + " — Kubikles"
	options.StartState = application.WindowStateNormal
	window := application.NewWindow(options)
	workspace := newWorkspace(client, nil)
	workspace.desktop = w.tools(window)
	workspace.themeManager = w.app.themeManager
	workspace.portForwardManager = w.app.portForwardManager
	workspace.metrics.preferenceOwner = &w.app.metrics
	child := &contextWindow{tab: tab, window: window, app: workspace, cancel: cancel}
	child.users.Store(1)
	target := windowEmitter(window)
	workspace.startWorkspace(lifetime, events.EmitterFunc(func(name string, args ...any) {
		if child.ready.Load() && lifetime.Err() == nil {
			target.Emit(name, args...)
		}
	}))
	w.app.attachWorkspace(workspace)
	child.bulk = workspace.newBulkHandler(false, nil)
	bindFileDrop(window, workspace)
	window.RegisterHook(wailevents.Common.WindowClosing, func(event *application.WindowEvent) {
		if !w.allowClose(window) {
			event.Cancel()
		}
	})
	window.OnWindowEvent(wailevents.Common.WindowClosing, func(*application.WindowEvent) {
		w.release(window)
	})
	w.mu.Lock()
	if w.closed {
		w.mu.Unlock()
		child.stop()
		return errWindowClosed
	}
	w.children[window] = child
	w.mu.Unlock()
	w.app.emitEvent("context-window:opened", tab)
	w.show(window)
	return nil
}

// UpdateView keeps native close and webview reload consistent with Redock.
// Draft contents never leave the webview.
func (w *ContextWindows) UpdateView(ctx context.Context, view string, hasDraft bool) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	child := w.children[callerWindow(ctx)]
	if child == nil {
		return errWindowClosed
	}
	child.hasDraft = hasDraft
	if view != "" && view != child.tab.View {
		child.tab.View = view
		w.app.emitEvent("context-window:opened", child.tab)
	}
	return nil
}

// A close can originate from the OS, the main window or the detached tab.
// Ask in the owning window before the native close destroys its editor.
func (w *ContextWindows) allowClose(window *application.WebviewWindow) bool {
	w.mu.Lock()
	child := w.children[window]
	if child == nil || !child.hasDraft {
		w.mu.Unlock()
		return true
	}
	if child.confirming {
		w.mu.Unlock()
		return false
	}
	child.confirming = true
	name := child.tab.Context
	w.mu.Unlock()

	focusWindow(window)
	discard := child.app.desktop.confirm("Discard unsaved drafts?",
		"Closing the "+name+" window will discard its unsaved resource drafts.", "Discard and close")
	w.mu.Lock()
	child.confirming = false
	if !discard {
		child.activate = false
	}
	w.mu.Unlock()
	return discard
}

// Redock selects the returning tab. A normal OS close restores the tab in
// the background. Both paths use the same close callback, exactly once.
func (w *ContextWindows) Redock(ctx context.Context, name string) error {
	caller := callerWindow(ctx)
	w.mu.Lock()
	child := w.findLocked(name)
	if child == nil || (caller != w.main && caller != child.window) {
		w.mu.Unlock()
		return errWindowClosed
	}
	child.activate = true
	w.mu.Unlock()
	child.window.Close()
	return nil
}

// Call uses the same generated, typed JSON dispatcher as the bulk transport.
// The process-wide App bindings are never a fallback for a detached window.
func (w *ContextWindows) Call(ctx context.Context, method string, args []json.RawMessage) (any, error) {
	w.mu.Lock()
	child := w.children[callerWindow(ctx)]
	if child == nil {
		w.mu.Unlock()
		return nil, errWindowClosed
	}
	child.users.Add(1)
	w.mu.Unlock()
	defer child.done()
	switch method {
	case "SwitchContext", "DeleteContext", "RenameContext", "UpdateContextDetail":
		return nil, errors.New("redock this context to switch or edit connections")
	case "StartEmbeddedBrowser":
		return nil, errors.New("manage the embedded browser in the main window")
	}
	return NewAppMethodCaller(child.app).CallMethod(method, args)
}

// Bulk reads and view windows bypass the bindings (including from workers).
// Each workspace has its own token. The selected handler still enforces all
// original bulk guards, including rejection of stale or unknown tokens.
func (w *ContextWindows) bulkHandler() http.Handler {
	main := w.app.newBulkHandler(false, nil)
	return http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		token := []byte(r.Header.Get(bulk.HeaderToken))
		w.mu.Lock()
		for _, child := range w.children {
			if subtle.ConstantTimeCompare(token, []byte(child.app.bulk.ensureToken())) == 1 {
				child.users.Add(1)
				w.mu.Unlock()
				defer child.done()
				child.bulk.ServeHTTP(rw, r)
				return
			}
		}
		w.mu.Unlock()
		main.ServeHTTP(rw, r)
	})
}

func (child *contextWindow) stop() {
	child.cancel()
	child.app.detachWorkspace()
	child.done()
}

// Shutdown runs on the native UI thread. Never wait there for a call that
// may itself need the UI thread (e.g. a file dialog). The registry lock
// prevents new calls once the window is removed. The last user cleans up.
func (child *contextWindow) done() {
	if child.users.Add(-1) == 0 {
		child.app.closeWorkspace()
	}
}

func (w *ContextWindows) release(window *application.WebviewWindow) {
	w.mu.Lock()
	child := w.children[window]
	delete(w.children, window)
	w.mu.Unlock()
	if child == nil {
		return
	}
	w.app.emitEvent("context-window:closed", child.tab, child.activate)
	if child.activate {
		focusWindow(w.main)
	} else if forwards := w.app.portForwardManager; forwards != nil && w.app.GetCurrentContext() != child.tab.Context {
		forwards.StopAllForContext(child.tab.Context)
	}
	child.stop()
}

func (w *ContextWindows) shutdown() {
	w.mu.Lock()
	w.closed = true
	children := w.children
	w.children = nil
	w.mu.Unlock()
	for _, child := range children {
		child.stop()
	}
}

// Window.EmitEvent broadcasts to all Wails windows. Dispatch directly to
// the owning webview so identical stream/view IDs cannot cross windows.
func windowEmitter(window application.Window) events.Emitter {
	return events.EmitterFunc(func(name string, args ...any) {
		window.DispatchWailsEvent(&application.CustomEvent{Name: name, Data: args})
	})
}

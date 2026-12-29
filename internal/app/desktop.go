//go:build !headless

package app

import (
	"embed"
	"net/http"
	"runtime"

	"kubikles/internal/e2ehook"
	"kubikles/pkg/bulk"
	"kubikles/pkg/compressedassets"
	"kubikles/pkg/crashlog"
	"kubikles/pkg/events"

	"github.com/wailsapp/wails/v3/pkg/application"
	wailevents "github.com/wailsapp/wails/v3/pkg/events"
)

// Only a development build can opt into Wails' frontend proxy.
var useFrontendDevServer bool

func (w *ContextWindows) desktopAssets(assets embed.FS) application.AssetOptions {
	static := compressedassets.WailsMiddleware(assets, "frontend/dist")
	if useFrontendDevServer {
		// Let Vite serve the page even when a previous production build left
		// index.html.gz in dist. Bulk requests still belong to this process.
		static = func(next http.Handler) http.Handler { return next }
	}
	return application.AssetOptions{
		Handler:    application.AssetFileServerFS(assets),
		Middleware: bulk.Chain(w.bulkHandler(), static),
	}
}

// RunDesktop initializes the service before Run can load the first webview.
func RunDesktop(assets embed.FS) {
	app := NewApp()
	windows := &ContextWindows{app: app, children: make(map[*application.WebviewWindow]*contextWindow)}
	host := application.New(application.Options{
		Name:        "Kubikles",
		Description: "Kubernetes cluster management",
		Services:    []application.Service{application.NewService(app), application.NewService(windows)},
		Assets:      windows.desktopAssets(assets),
		Mac:         application.MacOptions{ApplicationShouldTerminateAfterLastWindowClosed: true},
	})
	host.RegisterService(application.NewService(&DesktopClipboard{
		read: host.Clipboard.Text, write: host.Clipboard.SetText,
	}))
	// Keep the production origin stable across upgrades. WebKit keys
	// localStorage and IndexedDB by origin.
	startURL := "/"
	if !useFrontendDevServer && (runtime.GOOS == "darwin" || runtime.GOOS == "linux") {
		startURL = "wails://wails/"
	}
	windows.options = application.WebviewWindowOptions{
		Title: "Kubikles",
		URL:   startURL,
		Width: 1024, Height: 768,
		BackgroundColour: application.NewRGB(30, 30, 30),
		StartState:       application.WindowStateMaximised,
		EnableFileDrop:   true,
		Mac:              application.MacWindow{TitleBar: application.MacTitleBarHiddenInset},
	}
	window := host.Window.NewWithOptions(windows.options)
	windows.main = window
	windows.tools = func(win *application.WebviewWindow) *desktopTools { return nativeTools(host, win) }
	windows.show = func(win *application.WebviewWindow) {
		host.Window.Add(win)
		win.Run()
	}
	app.desktop = nativeTools(host, window)
	app.desktop.hasContextWindow = windows.hasContext
	window.OnWindowEvent(wailevents.Common.WindowClosing, func(*application.WindowEvent) {
		if len(windows.List()) > 0 {
			host.Quit()
		}
	})
	host.OnShutdown(func() {
		windows.shutdown()
		app.shutdown(host.Context())
	})

	// React takes one snapshot of the startup providers. Publish the complete
	// catalog before the first service call can read it.
	app.pluginStartup.Add(1)
	mainEvents := windowEmitter(window)
	app.startup(host.Context(), events.EmitterFunc(func(name string, args ...any) {
		// Only process-wide managers broadcast their changes.
		switch name {
		case "port-forward-event", "theme:changed", "theme:list-changed", "debug:log":
			host.Event.Emit(name, args)
		default:
			mainEvents.Emit(name, args...)
		}
	}))
	app.startPlugins(assets)
	app.pluginStartup.Done()

	if runtime.GOOS == "darwin" {
		// Keep accelerators in React so the Monaco editor receives the keys.
		menu := host.Menu.New()
		menu.AddRole(application.AppMenu)
		menu.AddRole(application.EditMenu)
		links := menu.AddSubmenu("Link")
		sendLink := func(name string) func(*application.Context) {
			return func(*application.Context) {
				if current := host.Window.Current(); current != nil {
					windowEmitter(current).Emit(name)
				}
			}
		}
		links.Add("Copy Kubikles Link").OnClick(sendLink("kubikles-link:copy"))
		links.Add("Open Kubikles Link from Clipboard").OnClick(sendLink("kubikles-link:open"))
		menu.AddRole(application.WindowMenu)
		host.Menu.SetApplicationMenu(menu)
	}

	bindFileDrop(window, app)
	e2ehook.Register(host, window)
	if err := host.Run(); err != nil {
		crashlog.LogFatal("Wails error: %v", err)
	}
}

func bindFileDrop(window *application.WebviewWindow, app *App) {
	window.OnWindowEvent(wailevents.Common.WindowFilesDropped, func(event *application.WindowEvent) {
		ctx := event.Context()
		if target := ctx.DropTargetDetails(); target != nil {
			app.emitEvent("kubikles:files-dropped", target.X, target.Y, ctx.DroppedFiles())
		}
	})
}

func nativeTools(host *application.App, window *application.WebviewWindow) *desktopTools {
	return &desktopTools{
		openURL: host.Browser.OpenURL,
		openFile: func(options fileDialogOptions) (string, error) {
			// GTK and Windows use Title. AppKit displays Message in the sheet.
			dialog := host.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{
				Window: window, Title: options.Title, Message: options.Title,
				CanChooseFiles: true, CanCreateDirectories: true,
			})
			for _, filter := range options.Filters {
				dialog.AddFilter(filter.DisplayName, filter.Pattern)
			}
			return dialog.PromptForSingleSelection()
		},
		saveFile: func(options fileDialogOptions) (string, error) {
			dialog := host.Dialog.SaveFileWithOptions(&application.SaveFileDialogOptions{
				Window: window, Title: options.Title, Message: options.Title,
				Filename: options.DefaultFilename, CanCreateDirectories: true,
			})
			for _, filter := range options.Filters {
				dialog.AddFilter(filter.DisplayName, filter.Pattern)
			}
			return dialog.PromptForSingleSelection()
		},
		confirm: func(title, message, action string) bool {
			// Callbacks may run before Show returns or later on the UI thread.
			answer := make(chan bool, 1)
			dialog := host.Dialog.Question().AttachToWindow(window).SetTitle(title).SetMessage(message)
			dialog.AddButton(action).OnClick(func() { answer <- true })
			dialog.AddButton("Cancel").SetAsDefault().SetAsCancel().OnClick(func() { answer <- false })
			dialog.Show()
			select {
			case ok := <-answer:
				return ok
			case <-host.Context().Done():
				return false
			}
		},
	}
}

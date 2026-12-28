//go:build !headless

package app

import (
	"context"
	"embed"
	"runtime"

	"kubikles/pkg/bulk"
	"kubikles/pkg/compressedassets"
	"kubikles/pkg/crashlog"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/menu"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/mac"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
)

// RunDesktop opens the desktop window and returns when the window closes.
// assets holds frontend/dist. Wails also binds the structs in extraBind.
// onStartup runs after the App starts.
func RunDesktop(assets embed.FS, extraBind []interface{}, onStartup func(context.Context)) {
	app := NewApp()
	// Wails starts the webview concurrently with OnStartup. React takes one
	// snapshot of startup providers, so its first read must see the full host.
	app.pluginStartup.Add(1)

	// Application menu — only on macOS, where it lives in the system menu bar.
	// On Windows/Linux a Menu is drawn as a native strip inside the window
	// (a white bar below the title bar), so leave it nil there.
	var appMenu *menu.Menu
	if runtime.GOOS == "darwin" {
		appMenu = menu.NewMenu()
		appMenu.Append(menu.AppMenu())  // App menu (required for macOS)
		appMenu.Append(menu.EditMenu()) // Edit menu (standard copy/paste/etc)
		// A Wails role menu takes no extra items, so links get their own
		// menu. The items have no accelerator: the frontend owns the key, and
		// a native accelerator takes the key away from the Monaco editor.
		linkMenu := appMenu.AddSubmenu("Link")
		linkMenu.AddText("Copy Kubikles Link", nil, func(*menu.CallbackData) {
			app.emitEvent("kubikles-link:copy")
		})
		linkMenu.AddText("Open Kubikles Link from Clipboard", nil, func(*menu.CallbackData) {
			app.emitEvent("kubikles-link:open")
		})
		appMenu.Append(menu.WindowMenu()) // Window menu (standard minimize/fullscreen/etc)
	}

	// Create application with options
	err := wails.Run(&options.App{
		Title:  "Kubikles",
		Width:  1024,
		Height: 768,
		AssetServer: &assetserver.Options{
			Assets:     assets,
			Middleware: bulk.Chain(app.newBulkHandler(false, nil), compressedassets.WailsMiddleware(assets, "frontend/dist")),
		},
		BackgroundColour: &options.RGBA{R: 30, G: 30, B: 30, A: 1},
		WindowStartState: options.Maximised,
		Menu:             appMenu,
		OnStartup: func(ctx context.Context) {
			app.startup(ctx)
			app.startPlugins(assets)
			app.pluginStartup.Done()
			if onStartup != nil {
				onStartup(ctx)
			}
		},
		OnShutdown: app.shutdown,
		DragAndDrop: &options.DragAndDrop{
			EnableFileDrop:     true,
			DisableWebViewDrop: true,
		},
		Bind: append([]interface{}{app}, extraBind...),
		Mac: &mac.Options{
			TitleBar: mac.TitleBarHiddenInset(),
			About: &mac.AboutInfo{
				Title:   "Kubikles",
				Message: "Kubernetes cluster management",
			},
		},
		Windows: &windows.Options{
			WebviewIsTransparent:              false,
			WindowIsTranslucent:               false,
			DisableWindowIcon:                 false,
			DisableFramelessWindowDecorations: false,
			WebviewUserDataPath:               "", // Use default (AppData/Local/kubikles)
			WebviewBrowserPath:                "", // Use system WebView2
		},
	})

	if err != nil {
		crashlog.LogFatal("Wails error: %v", err)
	}
}

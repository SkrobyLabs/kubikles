//go:build !e2e && !headless

package e2ehook

import "github.com/wailsapp/wails/v3/pkg/application"

// Register is a no-op outside tagged desktop tests.
func Register(*application.App, *application.WebviewWindow) {}

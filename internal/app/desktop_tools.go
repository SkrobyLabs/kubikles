package app

import "errors"

// Only the desktop host installs native tools. The HTTP dispatcher and the
// headless build share the same service methods without linking a WebView.
type desktopTools struct {
	openFile func(fileDialogOptions) (string, error)
	saveFile func(fileDialogOptions) (string, error)
	confirm  func(title, message string) bool
	openURL  func(string) error
}

type fileDialogOptions struct {
	Title           string
	DefaultFilename string
	Filters         []fileFilter
}

type fileFilter struct {
	DisplayName string
	Pattern     string
}

var errDesktopDialog = errors.New("native dialogs require the desktop application")

func (a *App) openFile(options fileDialogOptions) (string, error) {
	if a.desktop == nil {
		return "", errDesktopDialog
	}
	return a.desktop.openFile(options)
}

func (a *App) saveFile(options fileDialogOptions) (string, error) {
	if a.desktop == nil {
		return "", errDesktopDialog
	}
	return a.desktop.saveFile(options)
}

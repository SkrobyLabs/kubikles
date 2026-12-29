//go:build !headless

package app

import (
	"errors"
	"sync"
)

// DesktopClipboard retains native failure reporting. The Wails 3.2 JavaScript
// clipboard API drops the success flag returned by the Go clipboard manager.
// This service is registered only in a WebView, outside the HTTP dispatcher.
type DesktopClipboard struct {
	mu    sync.Mutex // Wails initializes the native clipboard lazily on first use.
	read  func() (string, bool)
	write func(string) bool
}

func (c *DesktopClipboard) Text() (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	text, ok := c.read()
	if !ok {
		return "", errors.New("could not read the clipboard")
	}
	return text, nil
}

func (c *DesktopClipboard) SetText(text string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.write(text) {
		return errors.New("could not write to the clipboard")
	}
	return nil
}

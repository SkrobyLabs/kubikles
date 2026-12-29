//go:build !headless

package app

import (
	"strings"
	"testing"
)

func TestDesktopClipboard(t *testing.T) {
	available := true
	var content string
	clipboard := &DesktopClipboard{
		read: func() (string, bool) { return content, available },
		write: func(text string) bool {
			content = text
			return available
		},
	}
	for _, text := range []string{"", "a Kubikles link"} {
		if err := clipboard.SetText(text); err != nil {
			t.Fatal(err)
		}
		if got, err := clipboard.Text(); err != nil || got != text {
			t.Fatalf("read %q, %v, want %q", got, err, text)
		}
	}

	available = false
	if err := clipboard.SetText("private"); err == nil || strings.Contains(err.Error(), "private") {
		t.Fatal("a failed write should return a generic error")
	}
	if got, err := clipboard.Text(); err == nil || got != "" {
		t.Fatal("a failed read should return no text and an error")
	}
}

package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func captureClipboard(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "clipboard")
	old := writeClipboard
	writeClipboard = func(text string) (string, error) { return "", os.WriteFile(path, []byte(text), 0600) }
	t.Cleanup(func() { writeClipboard = old })
	return path
}
func TestPlatformCommands(t *testing.T) {
	vars := map[string]string{}
	env := func(k string) string { return vars[k] }
	lookup := func(bin string) (string, error) {
		if bin == "xclip" {
			return "", os.ErrNotExist
		}
		return bin, nil
	}
	if clipboardCommand("linux", env, lookup) != nil {
		t.Fatal("headless session must use the terminal")
	}
	vars["DISPLAY"] = ":1"
	vars["WAYLAND_DISPLAY"] = "wayland-1"
	for _, tc := range []struct {
		platform string
		want     []string
	}{{"windows", []string{"powershell.exe"}}, {"darwin", []string{"pbcopy"}}, {"linux", []string{"wl-copy"}}, {"linux", []string{"xsel", "--clipboard", "--input"}}} {
		got := clipboardCommand(tc.platform, env, lookup)
		if len(got) < len(tc.want) || !slices.Equal(got[:len(tc.want)], tc.want) {
			t.Fatalf("%s: %v", tc.platform, got)
		}
		if tc.platform == "windows" && !strings.Contains(got[len(got)-1], "ReadToEnd()") {
			t.Fatal("expected stdin payload")
		}
		if tc.platform == "linux" {
			delete(vars, "WAYLAND_DISPLAY")
		}
	}
}

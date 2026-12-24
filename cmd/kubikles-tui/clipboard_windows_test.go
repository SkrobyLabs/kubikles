package main

import (
	"os"
	"os/exec"
	"testing"
)

// Only run on a disposable runner. Never replace a developer's clipboard.
func TestWindowsClipboardRoundTrip(t *testing.T) {
	if os.Getenv("KUBIKLES_TEST_CLIPBOARD") != "1" {
		t.Skip("requires a disposable clipboard")
	}
	want := "  café 世界 $HOME 'quotes'\r\nline two  "
	if _, err := writeClipboard(want); err != nil {
		t.Fatal(err)
	}
	got, err := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-STA", "-Command",
		"$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms; $bytes=[Text.Encoding]::UTF8.GetBytes([Windows.Forms.Clipboard]::GetText()); [Console]::OpenStandardOutput().Write($bytes,0,$bytes.Length)").Output()
	if err != nil || string(got) != want {
		t.Fatalf("clipboard returned %q, error %v", got, err)
	}
}

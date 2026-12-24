package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"unicode"

	"github.com/charmbracelet/x/ansi"
)

// Terminals can ignore this sequence and cannot report the result.
const (
	terminalNote  = " / sent to the terminal clipboard"
	terminalLimit = 1 << 20
)

var writeClipboard = func(text string) (note string, err error) {
	command := clipboardCommand(runtime.GOOS, os.Getenv, exec.LookPath)
	if command == nil {
		return terminalNote, terminalCopy(os.Stdout, text)
	}
	cmd := exec.Command(command[0], command[1:]...)
	cmd.Stdin = strings.NewReader(text)
	return "", cmd.Run()
}

// Use OSC 52. One Write call keeps the sequence between two screen updates.
func terminalCopy(out io.Writer, text string) error {
	if len(text) > terminalLimit {
		return fmt.Errorf("text is larger than 1 MiB, select a smaller range")
	}
	_, err := io.WriteString(out, ansi.SetSystemClipboard(text))
	return err
}

// Return nil if only the terminal can reach the clipboard of the user.
func clipboardCommand(platform string, env func(string) string, lookup func(string) (string, error)) []string {
	remote := env("SSH_TTY") != "" || env("SSH_CONNECTION") != ""
	if !remote {
		switch platform {
		case "darwin":
			return []string{"pbcopy"}
		case "windows":
			// Keep the payload out of both the process arguments and PowerShell syntax.
			return []string{"powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command",
				"$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Clipboard]::SetText([Console]::In.ReadToEnd())"}
		}
		if env("WAYLAND_DISPLAY") != "" {
			if path, err := lookup("wl-copy"); err == nil {
				return []string{path}
			}
		}
	}
	// A remote session has DISPLAY only if SSH forwards X11 to the client.
	if platform == "linux" && env("DISPLAY") != "" {
		if path, err := lookup("xclip"); err == nil {
			return []string{path, "-selection", "clipboard"}
		}
		if path, err := lookup("xsel"); err == nil {
			return []string{path, "--clipboard", "--input"}
		}
	}
	// By default tmux drops OSC 52 from applications, but can send its own.
	if env("TMUX") != "" {
		if path, err := lookup("tmux"); err == nil {
			return []string{path, "load-buffer", "-w", "-"}
		}
	}
	return nil
}

func editor(platform string, env func(string) string, lookup func(string) (string, error)) ([]string, error) {
	for _, name := range []string{"EDITOR", "VISUAL"} {
		value := strings.TrimSpace(env(name))
		if value == "" {
			continue
		}
		// An executable path can contain spaces without quotes.
		if _, err := lookup(value); err == nil {
			return []string{value}, nil
		}
		words, err := splitCommand(value, platform == "windows")
		if err != nil || len(words) == 0 || words[0] == "" {
			return nil, fmt.Errorf("cannot read the command in %s", name)
		}
		return words, nil
	}
	if platform == "windows" {
		return []string{"notepad.exe"}, nil
	}
	return []string{"vi"}, nil
}

// Split a command into words. Obey quotes, but do not start a shell. On
// Windows a backslash separates folders and does not escape a character.
func splitCommand(s string, windows bool) ([]string, error) {
	var words []string
	var word strings.Builder
	var quote rune
	open, escaped := false, false
	for _, r := range s {
		switch {
		case escaped:
			word.WriteRune(r)
			escaped = false
		case r == '\\' && !windows && quote != '\'':
			open, escaped = true, true
		case quote != 0 && r == quote:
			quote = 0
		case quote == 0 && (r == '"' || r == '\'' && !windows):
			open, quote = true, r
		case quote == 0 && unicode.IsSpace(r):
			if open {
				words = append(words, word.String())
				word.Reset()
				open = false
			}
		default:
			open = true
			word.WriteRune(r)
		}
	}
	if quote != 0 || escaped {
		return nil, fmt.Errorf("unfinished quote or escape")
	}
	if open {
		words = append(words, word.String())
	}
	return words, nil
}

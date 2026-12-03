//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"kubikles/pkg/events"
	"kubikles/pkg/k8s"
	"kubikles/pkg/terminal"
)

func TestStartTerminalSessionUsesAppKubeconfigPaths(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("KUBECONFIG", "inherited-config")

	bin := t.TempDir()
	script := `#!/bin/sh
printf '%s|%s|%s' "$KUBECONFIG" "$3" "$4"
`
	if err := os.WriteFile(filepath.Join(bin, "kubectl"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	extra := filepath.Join(t.TempDir(), "store kubeconfig")
	client := &k8s.Client{}
	client.SetExtraKubeconfigPaths([]string{extra})
	manager := terminal.NewManager()
	t.Cleanup(manager.CloseAllSessions)
	output := make(chan terminal.TerminalEvent, 4)
	manager.SetEmitter(events.EmitterFunc(func(_ string, data ...interface{}) {
		output <- data[0].(terminal.TerminalEvent)
	}))
	app := &App{k8sClient: client, terminalManager: manager}
	_, err := app.StartTerminalSession(terminal.SessionOptions{
		Context: "store", Namespace: "example", Pod: "example-pod",
	})
	if err != nil {
		t.Fatal(err)
	}

	var got strings.Builder
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	for {
		select {
		case event := <-output:
			got.WriteString(event.Data)
			if event.Done {
				want := filepath.Join(home, ".kube", "config") + string(os.PathListSeparator) + extra + "|--context|store"
				if got.String() != want {
					t.Fatalf("kubectl environment and context = %q, want %q", got.String(), want)
				}
				if env := os.Getenv("KUBECONFIG"); env != "inherited-config" {
					t.Fatalf("app KUBECONFIG = %q, want inherited-config", env)
				}
				return
			}
		case <-timer.C:
			t.Fatal("terminal session did not finish")
		}
	}
}

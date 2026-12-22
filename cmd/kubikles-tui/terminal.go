package main

import (
	"context"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync"

	tea "github.com/charmbracelet/bubbletea"
)

type tunnel struct {
	local  string
	retry  bool
	label  string
	cancel context.CancelFunc
}
type tunnelExit struct {
	t   *tunnel
	err error
}
type shellExit struct{ err error }
type lifetime struct {
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup
}

func (m *model) terminalDialog(action string) {
	if action == "tunnels" {
		m.forwardList()
		return
	}
	if len(m.rows) == 0 || m.client != nil && !m.allowWrites {
		return
	}
	r := m.rows[m.selected]
	d := dialog{kind: action, title: r.id(), lines: []string{m.cluster}}
	if action == "shell" {
		if m.kind != "Pods" || len(r.containers) == 0 {
			return
		}
		c := control{label: "Container", text: r.containers[0]}
		for _, name := range r.containers {
			c.choices = append(c.choices, option{name, name})
		}
		d.fields = []control{c, entry("Executable", "/bin/sh")}
		d.hint = "Run one executable in this pod. Exit to return."
		d.accept = "Connect"
	} else {
		remote := entry("Remote port", "80")
		d.hint = "Bind to 127.0.0.1 only. Press P to manage."
		if action == "controller" {
			d.title = "Ingress controller / " + m.cluster
			d.lines = []string{"Use the ingress hostname for Host or TLS SNI."}
			remote = entry("Controller", "ingress-nginx/ingress-nginx-controller:443")
			d.hint = "namespace/service:port   Ctrl+U clears"
		} else if m.kind == "Ingresses" {
			choices := ingressOptions(r)
			if len(choices) == 0 {
				m.push(dialog{kind: "help", title: "Ingress", lines: []string{"No supported Service backends"}})
				return
			}
			remote = control{label: "Backend", text: choices[0].value, choices: choices}
			d.hint = "Direct Service connection. Bypasses ingress rules and TLS."
		} else if m.kind != "Pods" && m.kind != "Services" {
			return
		}
		d.fields = []control{entry("Local port", "8080"), remote, toggle("Save", false), toggle("Reconnect", false)}
		d.accept = "Forward"
	}
	m.push(d)
}
func (m *model) submitTerminal(value string) tea.Cmd {
	d := m.topDialog()
	if d.kind == "tunnels" {
		return m.toggleForward(value)
	}
	if !m.allowWrites && m.client != nil {
		return nil
	}
	r := m.rows[m.selected]
	args := []string{"--context", m.cluster, "--namespace", r.ns}
	if d.kind == "shell" {
		file := d.fields[1].text
		if !slices.Contains(r.containers, value) || !strings.HasPrefix(file, "/") || strings.ContainsAny(file, " \t") {
			d.problem = "Choose a container and an absolute executable path"
			return nil
		}
		if m.client == nil {
			d.problem = "Shell requires a live cluster"
			return nil
		}
		m.dialogs = nil
		m.stopFeed()
		args = append(args, "exec", "-it", r.name, "-c", value, "--", file)
		return tea.ExecProcess(exec.Command("kubectl", args...), func(err error) tea.Msg { return shellExit{err} })
	}
	f := forward{Cluster: m.cluster, Namespace: r.ns, Target: known[m.kind].plural + "/" + r.name, Local: d.fields[0].text, Remote: d.fields[1].text, Retry: d.fields[3].text == "On"}
	if d.kind == "controller" {
		svc, port, _ := strings.Cut(f.Remote, ":")
		ns, name, _ := strings.Cut(svc, "/")
		f.Namespace, f.Target, f.Remote = ns, "services/"+name, port
	} else if m.kind == "Ingresses" {
		f.Target, f.Remote, _ = strings.Cut(f.Remote, ":")
	}
	return m.forwardFromDialog(f, d.fields[2].text == "On")
}
func runTUI(m model, opts []tea.ProgramOption) error {
	ctx, cancel := context.WithCancel(context.Background())
	life := &lifetime{ctx: ctx, cancel: cancel}
	m.life = life
	defer func() { cancel(); life.wg.Wait() }()
	final, err := tea.NewProgram(m, opts...).Run()
	if stopped, ok := final.(model); ok {
		stopped.stopFeed()
	}
	return err
}

func executable(name string) string {
	if path := os.Getenv(name); path != "" {
		return path
	}
	return "vi"
}

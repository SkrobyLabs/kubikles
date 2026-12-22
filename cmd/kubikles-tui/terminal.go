package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"

	tea "github.com/charmbracelet/bubbletea"
)

type tunnel struct {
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
		d := dialog{kind: action, title: "Local forwards", list: true, accept: "Stop", hint: "Enter stops the selected process"}
		for _, t := range m.tunnels {
			d.items = append(d.items, option{t.label, t.label})
		}
		if len(d.items) == 0 {
			d.problem = "No port forwards"
		}
		m.push(d)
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
		if m.kind != "Pods" && m.kind != "Services" {
			return
		}
		d.fields = []control{entry("Local port", "8080"), entry("Remote port", "80")}
		d.hint = "Bind to 127.0.0.1 only. Press P to manage."
		d.accept = "Forward"
	}
	m.push(d)
}
func (m *model) submitTerminal(value string) tea.Cmd {
	d := m.topDialog()
	if d.kind == "tunnels" {
		for _, t := range m.tunnels {
			if t.label == value {
				t.cancel()
				m.notice = "Stopping " + value
				break
			}
		}
		m.dialogs = nil
		return nil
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
	var ports []string
	for i, c := range d.fields {
		port, err := strconv.Atoi(c.text)
		if err != nil || port < 1 || port > 65535 {
			d.focus = i
			d.problem = "Ports must be between 1 and 65535"
			return nil
		}
		ports = append(ports, strconv.Itoa(port))
	}
	if m.client == nil {
		d.problem = "Forwarding requires a live cluster"
		return nil
	}
	mapping := strings.Join(ports, ":")
	target := known[m.kind].plural + "/" + r.name
	label := fmt.Sprintf("%s / %s / %s  %s", m.cluster, r.ns, target, mapping)
	for _, t := range m.tunnels {
		if t.label == label {
			d.problem = "Already started"
			return nil
		}
	}
	ctx, cancel := context.WithCancel(m.life.ctx)
	t := &tunnel{label, cancel}
	cmd := exec.CommandContext(ctx, "kubectl", append(args, "port-forward", "--address=127.0.0.1", target, mapping)...)
	var stderr strings.Builder
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		cancel()
		d.problem = err.Error()
		return nil
	}
	m.tunnels = append(m.tunnels, t)
	m.dialogs = nil
	m.notice = "Starting 127.0.0.1:" + ports[0] + "   P manage"
	m.life.wg.Add(1)
	done := make(chan tunnelExit, 1)
	life := m.life
	go func() {
		defer life.wg.Done()
		err := cmd.Wait()
		if ctx.Err() != nil {
			err = nil
		} else if err != nil {
			err = fmt.Errorf("%v %s", err, stderr.String())
		}
		cancel()
		done <- tunnelExit{t, err}
	}()
	return func() tea.Msg { return <-done }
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

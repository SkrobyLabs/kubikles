package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	networking "k8s.io/api/networking/v1"
	"k8s.io/apimachinery/pkg/util/validation"
)

type forward struct {
	Cluster, Namespace, Target, Local, Remote string
	Retry                                     bool
}

func (f forward) label() string {
	return fmt.Sprintf("%s:%s  %s / %s / %s", f.Local, f.Remote, f.Cluster, f.Namespace, f.Target)
}
func portNumber(s string) bool {
	n, err := strconv.Atoi(s)
	return err == nil && n >= 1 && n <= 65535 && strconv.Itoa(n) == s
}
func (f forward) validate() error {
	kind, name, _ := strings.Cut(f.Target, "/")
	if f.Cluster == "" || len(validation.IsDNS1123Label(f.Namespace)) > 0 || (kind != "pods" && kind != "services") || len(validation.IsDNS1123Subdomain(name)) > 0 {
		return fmt.Errorf("invalid forwarding target")
	}
	if !portNumber(f.Local) || (!portNumber(f.Remote) && (kind != "services" || len(validation.IsValidPortName(f.Remote)) > 0)) {
		return fmt.Errorf("choose ports 1-65535 or a named service port")
	}
	return nil
}
func ingressOptions(r row) []option {
	var obj networking.Ingress
	data, err := json.Marshal(r.object)
	if err != nil || json.Unmarshal(data, &obj) != nil {
		return nil
	}
	var options []option
	add := func(route string, b networking.IngressBackend) {
		if b.Service == nil {
			return
		}
		port := b.Service.Port.Name
		if port == "" {
			port = strconv.Itoa(int(b.Service.Port.Number))
		}
		target := "services/" + b.Service.Name + ":" + port
		options = append(options, option{route + "  ->  " + target, target})
	}
	if obj.Spec.DefaultBackend != nil {
		add("Default", *obj.Spec.DefaultBackend)
	}
	for _, rule := range obj.Spec.Rules {
		if rule.HTTP == nil {
			continue
		}
		for _, path := range rule.HTTP.Paths {
			add(rule.Host+path.Path, path.Backend)
		}
	}
	return options
}
func (m *model) readForwards() {
	data, err := os.ReadFile(m.path + "-forwards.json")
	if os.IsNotExist(err) {
		return
	}
	var saved []forward
	if err != nil || json.Unmarshal(data, &saved) != nil {
		m.forwardError = "Cannot read saved forwards"
		return
	}
	for _, f := range saved {
		if f.validate() != nil {
			m.forwardError = "Invalid saved forward"
			return
		}
	}
	m.forwards = saved
}
func (m *model) saveForward(f forward, remove bool) error {
	if m.forwardError != "" {
		return fmt.Errorf("%s", m.forwardError)
	}
	if m.path == "" || m.client == nil {
		return fmt.Errorf("no configuration directory")
	}
	next := slices.DeleteFunc(slices.Clone(m.forwards), func(v forward) bool { return v.label() == f.label() })
	if !remove {
		next = append(next, f)
	}
	if err := storeJSON(m.path+"-forwards.json", next); err != nil {
		return err
	}
	m.forwards = next
	return nil
}
func (m *model) forwardList() {
	d := dialog{kind: "tunnels", title: "Local forwards / 127.0.0.1", list: true, accept: "Toggle", hint: "Enter start/stop   Ctrl+D forget saved forward"}
	active := map[string]bool{}
	for _, t := range m.tunnels {
		active[t.label] = true
		status := "Stop"
		if t.retry {
			status = "Stop (retry on)"
		}
		d.items = append(d.items, option{status + "  " + t.label, "stop/" + t.label})
	}
	for _, f := range m.forwards {
		if f.Cluster == m.cluster && !active[f.label()] {
			d.items = append(d.items, option{"Start  " + f.label(), "start/" + f.label()})
		}
	}
	if len(d.items) == 0 {
		d.problem = "No active or saved forwards for this context"
	}
	if m.forwardError != "" {
		d.problem = m.forwardError
	}
	m.push(d)
}
func (m *model) toggleForward(value string) tea.Cmd {
	op, label, _ := strings.Cut(value, "/")
	if op == "stop" {
		for _, t := range m.tunnels {
			if t.label == label {
				t.cancel()
				m.notice = "Stopping " + label
			}
		}
		m.dialogs = nil
		return nil
	}
	for _, f := range m.forwards {
		if f.Cluster == m.cluster && f.label() == label {
			if op == "forget" {
				if err := m.saveForward(f, true); err != nil {
					m.topDialog().problem = err.Error()
					return nil
				}
				m.dialogs = nil
				m.forwardList()
				return nil
			}
			if op == "start" {
				return m.forwardFromDialog(f, false)
			}
		}
	}
	m.topDialog().problem = "Forward unavailable"
	return nil
}

func (m *model) forwardFromDialog(f forward, save bool) tea.Cmd {
	cmd, err := m.startForward(f)
	if err != nil {
		m.topDialog().problem = err.Error()
		return nil
	}
	m.dialogs = nil
	m.notice = "Starting 127.0.0.1:" + f.Local + "   P manage"
	if save {
		if err := m.saveForward(f, false); err != nil {
			m.notice = "Started but not saved: " + err.Error()
		}
	}
	return cmd
}

type restoreTunnels struct{}

func (m *model) restoreSaved() tea.Cmd {
	var cmds []tea.Cmd
	for _, f := range m.forwards {
		if f.Cluster != m.cluster {
			continue
		}
		cmd, err := m.startForward(f)
		if err != nil {
			m.notice = err.Error()
			continue
		}
		cmds = append(cmds, cmd)
	}
	return tea.Batch(cmds...)
}
func (m *model) startForward(f forward) (tea.Cmd, error) {
	if m.client == nil || !m.allowWrites || m.life == nil || f.Cluster != m.cluster {
		return nil, fmt.Errorf("requires live --allow-writes in the saved context")
	}
	if err := f.validate(); err != nil {
		return nil, err
	}
	for _, t := range m.tunnels {
		if t.local == f.Local {
			return nil, fmt.Errorf("port %s already in use", f.Local)
		}
	}
	life := m.life
	ctx, cancel := context.WithCancel(life.ctx)
	t := &tunnel{label: f.label(), cancel: cancel, local: f.Local, retry: f.Retry}
	var stderr strings.Builder
	run, after := life.command, life.after
	if run == nil {
		run = exec.CommandContext
	}
	if after == nil {
		after = time.After
	}
	command := func() *exec.Cmd {
		cmd := run(ctx, "kubectl", "--context", f.Cluster, "--namespace", f.Namespace, "port-forward", "--address=127.0.0.1", f.Target, f.Local+":"+f.Remote)
		cmd.Stderr = &stderr
		return cmd
	}
	cmd := command()
	if err := cmd.Start(); err != nil {
		cancel()
		return nil, err
	}
	m.tunnels = append(m.tunnels, t)
	life.wg.Add(1)
	done := make(chan tunnelExit, 1)
	go func() {
		defer life.wg.Done()
		defer cancel()
		delay := time.Second
		for {
			started := time.Now()
			err := cmd.Wait()
			if ctx.Err() != nil {
				done <- tunnelExit{t, nil}
				return
			}
			// Kubectl prints this text on every platform. A retry cannot help,
			// because another program has the port or the user may not open it.
			blocked := strings.Contains(stderr.String(), "unable to listen on any of the requested ports")
			if !f.Retry || blocked {
				if err != nil {
					err = fmt.Errorf("%s: %w %s", t.label, err, stderr.String())
				}
				done <- tunnelExit{t, err}
				return
			}
			if time.Since(started) > time.Minute {
				delay = time.Second
			}
			select {
			case <-ctx.Done():
				done <- tunnelExit{t, nil}
				return
			case <-after(delay):
			}
			delay = min(30*time.Second, delay*2)
			stderr.Reset()
			cmd = command()
			if err = cmd.Start(); err != nil {
				done <- tunnelExit{t, err}
				return
			}
		}
	}()
	return func() tea.Msg { return <-done }, nil
}

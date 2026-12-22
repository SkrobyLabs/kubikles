package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/pmezard/go-difflib/difflib"
)

type releasePlan struct {
	context, namespace, name, revision, action, first, second string
}
type releaseResult struct {
	plan releasePlan
	err  error
}

func (m *model) releaseDialog(action string) {
	if m.kind != "Releases" || len(m.rows) == 0 {
		return
	}
	r := m.rows[m.selected]
	revision := r.value("Revision")
	n, _ := strconv.Atoi(revision)
	d := dialog{kind: "release", title: action + " / " + r.name, lines: []string{m.cluster + " / " + r.ns + " / revision " + revision}, accept: "Review", plan: releasePlan{context: m.cluster, namespace: r.ns, name: r.name, revision: revision, action: action}}
	switch action {
	case "Compare revisions":
		d.fields = []control{entry("From", strconv.Itoa(max(1, n-1))), entry("To", revision)}
		d.hint = "Manifest differences may include secrets"
		d.accept = "Compare"
	case "Rollback":
		d.fields = []control{entry("Revision", strconv.Itoa(max(1, n-1)))}
	case "Upgrade":
		d.fields = []control{entry("Chart", ""), entry("Version", "")}
		d.hint = "repo/chart or oci:// reference. Reuses release values."
	}
	m.push(d)
}

var chartRef = regexp.MustCompile("^(oci://)?[a-zA-Z0-9][a-zA-Z0-9.:-]*(/[a-zA-Z0-9][a-zA-Z0-9._-]*)+$")
var chartVersion = regexp.MustCompile("^v?[0-9]+[.][0-9]+[.][0-9]+([-+][a-zA-Z0-9.+-]+)?$")

func (p releasePlan) helm(ctx context.Context, args ...string) (string, error) {
	base := []string{"--kube-context", p.context, "--namespace", p.namespace}
	cmd := exec.CommandContext(ctx, "helm", append(base, args...)...)
	out, err := cmd.Output()
	if e, ok := err.(*exec.ExitError); ok {
		return "", fmt.Errorf("helm %s: %w %s", args[0], err, e.Stderr)
	}
	return string(out), err
}
func (p releasePlan) diff(ctx context.Context) string {
	get := func(rev string) (string, error) { return p.helm(ctx, "get", "manifest", p.name, "--revision", rev) }
	a, err := get(p.first)
	if err != nil {
		return err.Error()
	}
	b, err := get(p.second)
	if err != nil {
		return err.Error()
	}
	if a == b {
		return "No differences"
	}
	diff, err := difflib.GetUnifiedDiffString(difflib.UnifiedDiff{A: difflib.SplitLines(a), B: difflib.SplitLines(b), FromFile: p.name + " revision " + p.first, ToFile: p.name + " revision " + p.second, Context: 3})
	if err != nil {
		return err.Error()
	}
	return diff
}
func (p releasePlan) apply(ctx context.Context) error {
	raw, err := p.helm(ctx, "history", p.name, "--max", "1", "-o", "json")
	if err != nil {
		return err
	}
	var records []struct{ Revision int }
	if json.Unmarshal([]byte(raw), &records) != nil || len(records) != 1 || strconv.Itoa(records[0].Revision) != p.revision {
		return fmt.Errorf("release changed or revision unavailable, refresh and retry")
	}
	switch p.action {
	case "Rollback":
		_, err = p.helm(ctx, "rollback", p.name, p.first, "--wait")
	case "Upgrade":
		_, err = p.helm(ctx, "upgrade", p.name, p.first, "--version", p.second, "--reuse-values", "--wait")
	default:
		return fmt.Errorf("unknown release action")
	}
	return err
}

func (m *model) submitRelease() tea.Cmd {
	d := m.topDialog()
	p := d.plan
	if m.client == nil || m.kind != "Releases" || m.cluster != p.context || len(m.rows) == 0 {
		d.problem = "Select a live release"
		return nil
	}
	r := m.rows[m.selected]
	if r.name != p.name || r.ns != p.namespace || r.value("Revision") != p.revision || strings.HasPrefix(r.name, "-") {
		d.problem = "Release changed. Refresh first"
		return nil
	}
	if d.kind == "release" {
		p.first = strings.TrimSpace(d.fields[0].text)
		if len(d.fields) > 1 {
			p.second = strings.TrimSpace(d.fields[1].text)
		}
		rev := func(s string) bool { n, e := strconv.Atoi(s); return e == nil && n > 0 && strconv.Itoa(n) == s }
		switch p.action {
		case "Compare revisions":
			if !rev(p.first) || !rev(p.second) {
				d.problem = "Enter two positive revisions"
				return nil
			}
			m.dialogs = nil
			return m.reportPage("Comparison", p.diff)
		case "Rollback":
			if !rev(p.first) || p.first == p.revision {
				d.problem = "Enter a different positive revision"
				return nil
			}
		case "Upgrade":
			if !chartRef.MatchString(p.first) || !chartVersion.MatchString(p.second) {
				d.problem = "Specify repo/chart and exact version, e.g. 1.2.3"
				return nil
			}
		}
	}
	if !m.allowWrites || m.writing || m.page != "" || !(p.action == "Upgrade" || p.action == "Rollback") {
		d.problem = "Release changes unavailable"
		return nil
	}
	if d.kind == "release" {
		target := "Rollback to revision " + p.first
		if p.action == "Upgrade" {
			target = "Upgrade to " + p.first + " " + p.second + " with existing values"
		}
		m.push(dialog{kind: "releaseConfirm", plan: p, title: p.action + " / confirm", lines: []string{p.context + " / " + p.namespace + " / " + p.name, "Current revision " + p.revision, target, "Helm may replace resources and run chart hooks."}, fields: []control{entry("Release name", "")}, focus: 2, accept: p.action, hint: "Type release name, Tab to confirm"})
		return nil
	}
	if d.focus != d.buttons() || d.fields[0].text != p.name {
		d.problem = "Type the release name, then Tab to confirm"
		return nil
	}
	m.dialogs = nil
	m.writing = true
	m.notice = p.action + " in progress / " + p.name
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Minute)
		defer cancel()
		return releaseResult{p, p.apply(ctx)}
	}
}

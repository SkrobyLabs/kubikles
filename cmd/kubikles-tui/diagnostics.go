package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	auth "k8s.io/api/authorization/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"kubikles/pkg/k8s"
)

func (m *model) accessDialog() {
	d := m.resource()
	ns := ""
	if d.scoped && m.namespace != "*" {
		ns = m.namespace
	}
	if len(m.rows) > 0 {
		ns = m.rows[m.selected].ns
	}
	m.push(dialog{kind: "access", title: "Can I? / " + m.cluster, fields: []control{
		entry("Verb", "get"), entry("Resource", d.plural), entry("API group", d.group), entry("Namespace", ns), entry("Name", ""),
	}, accept: "Check", hint: "Blank namespace checks cluster scope. Use pods/log for logs."})
}

func (m *model) checkAccess() tea.Cmd {
	d := m.topDialog()
	val := func(i int) string { return strings.TrimSpace(d.fields[i].text) }
	resource, sub, _ := strings.Cut(val(1), "/")
	if resource == "" || val(0) == "" || strings.Contains(sub, "/") || val(3) == "*" {
		d.problem = "Specify verb, resource and a namespace or blank"
		return nil
	}
	attr := auth.ResourceAttributes{Resource: resource, Subresource: sub, Verb: val(0), Group: val(2), Namespace: val(3), Name: val(4)}
	m.dialogs = nil
	snapshot := *m
	return m.reportPage("Access check", func(ctx context.Context) string { return snapshot.reviewAccess(ctx, attr) })
}
func (m model) reviewAccess(ctx context.Context, a auth.ResourceAttributes) string {
	ns := a.Namespace
	if ns == "" {
		ns = "cluster scope"
	}
	title := fmt.Sprintf("%s / %s\n%s %s %s %s %s\n", m.cluster, ns, a.Verb, a.Group, a.Resource, a.Subresource, a.Name)
	if m.api == nil {
		return title + "DEMO / no access review sent"
	}
	body, err := json.Marshal(auth.SelfSubjectAccessReview{TypeMeta: meta.TypeMeta{APIVersion: "authorization.k8s.io/v1", Kind: "SelfSubjectAccessReview"}, Spec: auth.SelfSubjectAccessReviewSpec{ResourceAttributes: &a}})
	if err != nil {
		return err.Error()
	}
	raw, err := m.api.Post().AbsPath("/apis/authorization.k8s.io/v1/selfsubjectaccessreviews").SetHeader("Content-Type", "application/json").Body(body).DoRaw(ctx)
	if err != nil {
		return title + "Unknown / " + err.Error()
	}
	var result auth.SelfSubjectAccessReview
	if err = json.Unmarshal(raw, &result); err != nil {
		return title + "Unknown / " + err.Error()
	}
	s := result.Status
	verdict := "Denied"
	if s.Allowed {
		verdict = "Allowed"
	} else if s.EvaluationError != "" && !s.Denied {
		verdict = "Unknown"
	}
	return title + "\n-- " + verdict + "\n" + s.Reason + "\n" + s.EvaluationError
}
func (m model) timeline() string {
	r := m.rows[m.selected]
	if m.client == nil {
		return "-- DEMO / last hour\n12:04:12   Normal   Pod/" + r.name + "\n  Started container"
	}
	data, err := m.client.GetFlowTimeline(k8s.FlowTimelineRequest{ResourceType: m.dependencyKind(), Namespace: r.ns, Name: r.name, DurationMinutes: 60, MaxEntries: 300})
	if err != nil {
		return err.Error()
	}
	var b strings.Builder
	fmt.Fprintf(&b, "-- Last hour / %d related events, latest first\n", len(data))
	for _, e := range data {
		fmt.Fprintf(&b, "\n%s  %-8s %s/%s\n  %s\n", e.Timestamp.UTC().Format(time.RFC3339), e.Severity, e.Namespace, e.ResourceRef, e.Message)
	}
	if len(data) == 0 {
		b.WriteString("No events returned. Check Events permissions.")
	}
	return b.String()
}

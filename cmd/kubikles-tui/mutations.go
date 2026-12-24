package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/pmezard/go-difflib/difflib"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/rest"
	"sigs.k8s.io/yaml"
)

type mutation struct {
	verb, cluster, kind, namespace, name string
	uid                                  types.UID
	version                              string
	body                                 []byte
	api                                  *rest.RESTClient
	target                               resource
	draft                                *edited // unapplied editor text
}
type edited struct {
	op                mutation
	original, updated string
	err               error
}
type mutationResult struct {
	count int
	op    mutation // the operation that failed
	err   error
}

func (m model) canMutate() bool {
	if !m.allowWrites || m.client == nil || m.writing || m.page != "" {
		return false
	}
	switch m.kind {
	case "Contexts", "Definitions", "Secrets", "Releases", "Events", "Nodes", "Namespaces":
		return false
	}
	return m.resource().plural != ""
}
func (m model) identity(r row, verb string) (mutation, error) {
	op := mutation{verb: verb, cluster: m.cluster, kind: m.kind, namespace: r.ns, name: r.name}
	data, err := json.Marshal(r.object)
	if err != nil {
		return op, err
	}
	var obj unstructured.Unstructured
	if err = json.Unmarshal(data, &obj.Object); err != nil {
		return op, err
	}
	op.uid, op.version = obj.GetUID(), obj.GetResourceVersion()
	if op.uid == "" || op.version == "" {
		return op, fmt.Errorf("missing UID or resource version for %s", r.id())
	}
	return op, nil
}
func (m *model) beginMutation(verb string) tea.Cmd {
	if !m.canMutate() || (verb != "create" && len(m.rows) == 0) {
		return nil
	}
	if verb == "delete" {
		var ops []mutation
		lines := []string{m.cluster + " / " + m.kind}
		for _, r := range m.all {
			if len(m.marked) > 0 && !m.marked[r.id()] || len(m.marked) == 0 && r.id() != m.rows[m.selected].id() {
				continue
			}
			op, err := m.identity(r, verb)
			if err != nil {
				m.topDialog().problem = err.Error()
				return nil
			}
			ops = append(ops, op)
			lines = append(lines, r.id())
		}
		if len(ops) == 0 || len(ops) < len(m.marked) {
			m.topDialog().problem = "Selection changed. Clear marks and retry."
			return nil
		}
		m.push(dialog{kind: "mutation", title: fmt.Sprintf("Delete %d %s?", len(ops), m.kind), lines: lines, ops: ops, fields: []control{entry("Type DELETE", "")}, accept: "Delete", focus: 2, hint: "Review all targets. Ctrl+U clears input."})
		return nil
	}
	d := m.resource()
	op := mutation{cluster: m.cluster, kind: m.kind, verb: verb}
	var original string
	if verb == "create" {
		if d.scoped && m.namespace == "*" {
			m.topDialog().problem = "Choose a namespace first"
			return nil
		}
		kind := strings.TrimSuffix(m.kind, "s")
		if strings.HasPrefix(m.kind, "cr:") {
			kind = d.title
		}
		if s := map[string]string{"Ingresses": "Ingress", "StorageClasses": "StorageClass", "IngressClasses": "IngressClass", "PriorityClasses": "PriorityClass", "NetworkPolicies": "NetworkPolicy", "PVCs": "PersistentVolumeClaim", "PVs": "PersistentVolume", "HPAs": "HorizontalPodAutoscaler", "PDBs": "PodDisruptionBudget", "Endpoints": "Endpoints", "ValidatingWebhooks": "ValidatingWebhookConfiguration", "MutatingWebhooks": "MutatingWebhookConfiguration"}[m.kind]; s != "" {
			kind = s
		}
		version := d.version
		if d.group != "" {
			version = d.group + "/" + version
		}
		original = fmt.Sprintf("apiVersion: %s\nkind: %s\nmetadata:\n  name: \n", version, kind)
		if d.scoped {
			op.namespace = m.namespace
			original += "  namespace: " + m.namespace + "\n"
		}
	} else {
		r := m.rows[m.selected]
		var err error
		op, err = m.identity(r, verb)
		if err != nil {
			m.topDialog().problem = err.Error()
			return nil
		}
		original = asYAML(r.object)
	}
	op.api, op.target = m.api, d
	return m.launchEditor(op, original, original)
}

// Open text in the editor. Keep the dialog if the editor cannot get a file.
func (m *model) launchEditor(op mutation, original, text string) tea.Cmd {
	command, err := editor(runtime.GOOS, os.Getenv, exec.LookPath)
	if err != nil {
		m.topDialog().problem = err.Error()
		return nil
	}
	file, err := os.CreateTemp("", "kubikles-*.yaml")
	if err != nil {
		m.topDialog().problem = err.Error()
		return nil
	}
	_, err = file.WriteString(text)
	closeErr := file.Close()
	if err != nil || closeErr != nil {
		os.Remove(file.Name())
		m.topDialog().problem = "Cannot write temporary YAML"
		return nil
	}
	m.dialogs = nil
	cmd := exec.Command(command[0], append(command[1:], file.Name())...)
	return tea.ExecProcess(cmd, func(err error) tea.Msg {
		defer os.Remove(file.Name())
		return readEdit(op, original, text, file.Name(), err)
	})
}

// Read the text even if the editor failed, so that no typed work is lost.
func readEdit(op mutation, original, text, path string, err error) edited {
	msg := edited{op: op, original: original, updated: text, err: err}
	data, readErr := os.ReadFile(path)
	if readErr == nil {
		msg.updated = string(data)
	} else if err == nil {
		msg.err = readErr
	}
	return msg
}

// Offer the editor again with the text that was not applied.
func (m *model) retryEdit(e edited, err error) {
	lines := []string{e.op.cluster + " / " + e.op.kind + " / " + e.op.namespace + " / " + e.op.name, err.Error()}
	if apierrors.IsConflict(err) {
		lines = append(lines, "The resource changed on the server. Copy your changes from the editor, then refresh and edit the new version.")
	}
	m.push(dialog{kind: "editRetry", title: "Edit not applied", lines: lines, draft: &e, accept: "Edit again", hint: "Enter edit again   Esc discard"})
}

func validateEdit(e edited) (mutation, error) {
	op := e.op
	var old, obj unstructured.Unstructured
	if err := yaml.Unmarshal([]byte(e.original), &old.Object); err != nil {
		return op, err
	}
	if strings.Contains("\n"+e.updated, "\n---") {
		return op, fmt.Errorf("use a single YAML document without separators")
	}
	data, err := yaml.YAMLToJSONStrict([]byte(e.updated))
	if err != nil {
		return op, err
	}
	if err := obj.UnmarshalJSON(data); err != nil {
		return op, err
	}
	if old.GetKind() != obj.GetKind() || old.GetAPIVersion() != obj.GetAPIVersion() || op.namespace != obj.GetNamespace() {
		return op, fmt.Errorf("cannot change kind, version or namespace")
	}
	if op.verb == "edit" && (obj.GetName() != op.name || obj.GetUID() != op.uid || obj.GetResourceVersion() != op.version) {
		return op, fmt.Errorf("cannot change name, UID or resource version")
	}
	if len(validation.IsDNS1123Subdomain(obj.GetName())) > 0 {
		return op, fmt.Errorf("invalid resource name")
	}
	op.name = obj.GetName()
	op.body = data
	return op, nil
}

func (m *model) review(e edited) {
	if e.original == e.updated {
		m.notice = "No changes"
		if e.err != nil {
			m.notice = e.err.Error()
		}
		return
	}
	if e.err != nil {
		m.retryEdit(e, e.err)
		return
	}
	op, err := validateEdit(e)
	if err != nil {
		m.retryEdit(e, err)
		return
	}
	op.draft = &e
	before := e.original
	if op.verb == "create" {
		before = ""
	}
	diff, err := difflib.GetUnifiedDiffString(difflib.UnifiedDiff{A: difflib.SplitLines(before), B: difflib.SplitLines(e.updated), FromFile: "current", ToFile: "proposed", Context: 2})
	if err != nil {
		m.retryEdit(e, err)
		return
	}
	m.push(dialog{kind: "mutation", title: op.verb + " / " + op.kind, lines: strings.Split(op.cluster+" / "+op.namespace+" / "+op.name+"\n"+diff, "\n"), ops: []mutation{op}, accept: "Submit", focus: 1, hint: "PgDn review   Tab confirm   Esc discard"})
}

func (m *model) submitMutation() tea.Cmd {
	d := m.topDialog()
	if len(d.ops) == 0 || !m.allowWrites || m.client == nil {
		return nil
	}
	if m.writing {
		d.problem = "Wait for the active request"
		return nil
	}
	// A delete uses the visible list. An edit carries its own target, because
	// the user can open another view before a failed edit returns.
	remove := d.ops[0].verb == "delete"
	if remove && !m.canMutate() {
		return nil
	}
	if remove && (d.fields[0].text != "DELETE" || d.focus != d.buttons()) {
		d.problem = "Type DELETE, then Tab to Delete"
		return nil
	}
	ops := d.ops
	for _, op := range ops {
		if remove && (op.cluster != m.cluster || op.kind != m.kind) {
			d.problem = "Context changed"
			return nil
		}
	}
	api, res := m.api, m.resource()
	if !remove {
		api, res = ops[0].api, ops[0].target
	}
	m.dialogs = nil
	m.writing = true
	m.notice = "Submitting..."
	return func() tea.Msg {
		for i, op := range ops {
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			path := res.path(op.namespace)
			var err error
			switch op.verb {
			case "edit":
				_, err = api.Put().AbsPath(path, op.name).SetHeader("Content-Type", "application/json").Body(op.body).DoRaw(ctx)
			case "create":
				_, err = api.Post().AbsPath(path).SetHeader("Content-Type", "application/json").Body(op.body).DoRaw(ctx)
			case "delete":
				preconditions := meta.Preconditions{UID: &op.uid, ResourceVersion: &op.version}
				// The API server orphans the pods of a batch/v1 Job by default.
				policy := meta.DeletePropagationBackground
				data, _ := json.Marshal(meta.DeleteOptions{Preconditions: &preconditions, PropagationPolicy: &policy})
				_, err = api.Delete().AbsPath(path, op.name).SetHeader("Content-Type", "application/json").Body(data).DoRaw(ctx)
			}
			cancel()
			if err != nil {
				return mutationResult{i, op, fmt.Errorf("%s/%s: %w", op.namespace, op.name, err)}
			}
		}
		return mutationResult{count: len(ops)}
	}
}

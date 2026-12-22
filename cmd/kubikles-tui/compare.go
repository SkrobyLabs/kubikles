package main

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/pmezard/go-difflib/difflib"
)

// Compare the two snapshots already displayed in this context. Do not fetch
// extra resources or change the object used by the inspector.
func comparisonYAML(r row, full bool) (string, error) {
	if full {
		return asYAML(r.object), nil
	}
	data, err := json.Marshal(r.object)
	if err != nil {
		return "", err
	}
	var obj map[string]any
	if err := json.Unmarshal(data, &obj); err != nil {
		return "", err
	}
	delete(obj, "status")
	if meta, ok := obj["metadata"].(map[string]any); ok {
		for _, key := range []string{"name", "namespace", "creationTimestamp", "generation", "managedFields", "resourceVersion", "uid", "ownerReferences"} {
			delete(meta, key)
		}
		if annotations, ok := meta["annotations"].(map[string]any); ok {
			delete(annotations, "kubectl.kubernetes.io/last-applied-configuration")
		}
	}
	return asYAML(obj), nil
}

func (m *model) compareDialog() {
	if len(m.all) < 2 || len(m.rows) == 0 || m.kind == "Secrets" || m.kind == "Contexts" {
		return
	}
	source := m.rows[m.selected]
	target := control{label: "Compare with"}
	for i, r := range m.all {
		if r.id() != source.id() {
			target.choices = append(target.choices, option{strings.TrimPrefix(r.id(), "/"), strconv.Itoa(i)})
		}
	}
	if len(target.choices) == 0 {
		return
	}
	target.text = target.choices[0].value
	m.push(dialog{kind: "compare", title: "Compare / " + source.name, fields: []control{target, toggle("Full YAML", false)}, accept: "Compare", hint: "Off skips status and generated identity fields"})
}
func (m *model) compareSnapshots(value string, full bool) tea.Cmd {
	index, err := strconv.Atoi(value)
	if err != nil || index < 0 || index >= len(m.all) {
		m.topDialog().problem = "Select another resource"
		return nil
	}
	left, right := m.rows[m.selected], m.all[index]
	m.dialogs = nil
	m.page = "Comparison"
	m.tab = -1
	m.offset = 0
	m.links = nil
	m.search = ""
	m.request++
	m.refreshing = false
	m.body = "Comparing..."
	doc := document{request: m.request, page: m.page}
	return func() tea.Msg {
		a, err := comparisonYAML(left, full)
		if err != nil {
			doc.body = err.Error()
			return doc
		}
		b, err := comparisonYAML(right, full)
		if err != nil {
			doc.body = err.Error()
			return doc
		}
		doc.body, err = difflib.GetUnifiedDiffString(difflib.UnifiedDiff{A: difflib.SplitLines(a), B: difflib.SplitLines(b), FromFile: left.id(), ToFile: right.id(), Context: 3})
		if err != nil {
			doc.body = err.Error()
		} else if doc.body == "" {
			doc.body = fmt.Sprintf("No differences between %s and %s in this view.", left.id(), right.id())
		}
		return doc
	}
}

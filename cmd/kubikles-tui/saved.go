package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/util/validation"
)

type savedView struct {
	Name, Cluster, Kind, Namespace, Filter, Sort string
	Reverse                                      bool
}

func (m *model) readViews() {
	data, err := os.ReadFile(m.path + "-views.json")
	if os.IsNotExist(err) {
		return
	}
	if err != nil || json.Unmarshal(data, &m.saved) != nil {
		m.saved = nil
		m.viewsError = "Cannot read saved views"
	}
}
func (m *model) storeViews(views []savedView) error {
	if m.client == nil {
		return nil
	}
	if m.path == "" {
		return fmt.Errorf("No configuration directory")
	}
	return storeJSON(m.path+"-views.json", views)
}
func storeJSON(path string, views any) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, ".views-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	err = json.NewEncoder(file).Encode(views)
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(file.Name(), path)
}
func (m *model) viewDialog(kind string) {
	d := dialog{kind: kind, title: "Save view  /  " + m.title(m.kind), accept: "Save", fields: []control{entry("Name", ""), entry("Filter", m.filter)}, hint: "Save namespace, filter and sort for this context"}
	if kind == "views" {
		d.title = "Saved views  /  " + m.cluster
		d.fields = []control{entry("Search", "")}
		d.list = true
		d.accept = "Open"
		for _, v := range m.saved {
			if v.Cluster == m.cluster {
				d.items = append(d.items, option{v.Name + "  /  " + m.title(v.Kind) + "  /  " + v.Namespace, v.Name})
			}
		}
		d.hint = "Enter open   Ctrl+D remove selected view"
	}
	if m.viewsError != "" {
		d.problem = m.viewsError
		d.loading = true
	}
	m.push(d)
}
func (m *model) submitView(value string) tea.Cmd {
	d := m.topDialog()
	value = strings.TrimSpace(value)
	if value == "" {
		d.problem = "Enter a view name"
		return nil
	}
	i := slices.IndexFunc(m.saved, func(v savedView) bool { return v.Name == value && v.Cluster == m.cluster })
	if d.kind == "save" {
		if i >= 0 {
			d.problem = "A view with this name already exists"
			return nil
		}
		views := append(slices.Clone(m.saved), savedView{value, m.cluster, m.kind, m.namespace, d.fields[1].text, m.sortCol, m.reverse})
		if err := m.storeViews(views); err != nil {
			d.problem = err.Error()
			return nil
		}
		m.saved = views
		m.dialogs = nil
		m.notice = "Saved " + value
		return nil
	}
	if i < 0 {
		return nil
	}
	if d.kind == "removeView" {
		views := slices.Delete(slices.Clone(m.saved), i, i+1)
		if err := m.storeViews(views); err != nil {
			d.problem = err.Error()
			return nil
		}
		m.saved = views
		m.dialogs = nil
		m.notice = "Removed " + value
		return nil
	}
	v := m.saved[i]
	if _, ok := m.custom[v.Kind]; !ok && resolve(v.Kind) != v.Kind || v.Kind == "" || v.Namespace != "*" && len(validation.IsDNS1123Label(v.Namespace)) > 0 {
		d.problem = "Resource or namespace unavailable"
		return nil
	}
	m.dialogs = nil
	m.namespace = v.Namespace
	cmd := m.open(v.Kind)
	m.filter, m.sortCol, m.reverse = v.Filter, v.Sort, v.Reverse
	return cmd
}

func denied(err error) bool { return apierrors.IsForbidden(err) }
func (m *model) readScopes() {
	data, err := os.ReadFile(m.path + "-scopes.json")
	if err == nil {
		_ = json.Unmarshal(data, &m.scopes)
	}
}
func (m *model) restoreScope() {
	ns := m.scopes[m.cluster]
	m.autoScope = ns == "" || ns == "*"
	if m.autoScope || len(validation.IsDNS1123Label(ns)) != 0 {
		ns = "*"
	}
	m.namespace = ns
	m.lastNS = "default"
}
func (m *model) rememberScope() {
	if m.client == nil || m.path == "" {
		return
	}
	if m.scopes == nil {
		m.scopes = map[string]string{}
	}
	m.scopes[m.cluster] = m.namespace
	data, _ := json.Marshal(m.scopes)
	path := m.path + "-scopes.json"
	if os.MkdirAll(filepath.Dir(path), 0700) != nil || os.WriteFile(path, data, 0600) != nil {
		m.notice = "Could not save namespace selection"
	}
}

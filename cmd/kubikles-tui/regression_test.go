package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"

	"kubikles/pkg/k8s"
)

const editable = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: web\n  namespace: default\n  uid: abc\n  resourceVersion: \"42\"\ndata:\n  key: old\n"

func isQuit(cmd tea.Cmd) bool {
	if cmd == nil {
		return false
	}
	_, ok := cmd().(tea.QuitMsg)
	return ok
}
func liveModel(t *testing.T, handler http.HandlerFunc) *model {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	api, err := rest.UnversionedRESTClientFor(&rest.Config{Host: server.URL, ContentConfig: rest.ContentConfig{NegotiatedSerializer: scheme.Codecs.WithoutConversion()}})
	if err != nil {
		t.Fatal(err)
	}
	m := demoModel()
	m.client, m.api, m.allowWrites = &k8s.Client{}, api, true
	return m
}
func configMapEdit(m *model, updated string) edited {
	op := mutation{verb: "edit", cluster: m.cluster, kind: "ConfigMaps", namespace: "default", name: "web", uid: "abc", version: "42", api: m.api, target: known["ConfigMaps"]}
	return edited{op: op, original: editable, updated: updated}
}

func TestForbiddenGraphLinkDoesNotPanic(t *testing.T) {
	m := demoModel()
	keys(m, "d", "down")
	next, _ := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	*m = next.(model)
	send(m, result{m.request, nil, errors.New("forbidden")})
	if m.page != "Unavailable" {
		t.Fatal(m.page)
	}
	keys(m, "enter")
	keys(m, "esc")
	if m.page != "Dependencies" || m.kind != "Pods" {
		t.Fatalf("Esc returned to %s %s", m.page, m.kind)
	}
}

func TestRefreshKeepsListOpenedFromNestedGraph(t *testing.T) {
	m := demoModel()
	keys(m, "d", "down", "enter")
	if m.page != "Details" || m.kind != "Secrets" {
		t.Fatalf("linked resource not open: %s %s", m.page, m.kind)
	}
	keys(m, "d", "g")
	if m.page != "" {
		t.Fatal("root block did not open the list")
	}
	keys(m, "r")
	if m.page != "" {
		t.Fatalf("refresh opened %s", m.page)
	}
}

func TestDurationColumnsSortByTime(t *testing.T) {
	cell := func(key, value string) row { return row{fields: []field{{key, value}}} }
	order := []string{"9s", "4m30s", "2h", "10d", "2y35d", "<unknown>"}
	for i := range order[1:] {
		if compare(cell("Age", order[i]), cell("Age", order[i+1]), "Age") >= 0 || compare(cell("Last Seen", order[i+1]), cell("Last Seen", order[i]), "Last Seen") <= 0 {
			t.Errorf("%s must sort before %s", order[i], order[i+1])
		}
	}
	created := func(at string) row {
		return row{object: map[string]any{"metadata": map[string]any{"creationTimestamp": at}}, fields: []field{{"Age", "5d"}}}
	}
	if compare(created("2026-01-02T00:00:01Z"), created("2026-01-02T00:00:00Z"), "Age") >= 0 {
		t.Error("equal labels must sort by creation time")
	}
}

func TestDeletePropagatesToDependents(t *testing.T) {
	m := liveModel(t, func(w http.ResponseWriter, r *http.Request) {
		var d meta.DeleteOptions
		if json.NewDecoder(r.Body).Decode(&d) != nil || d.PropagationPolicy == nil || *d.PropagationPolicy != meta.DeletePropagationBackground {
			t.Errorf("delete can orphan pods: %+v", d)
		}
		w.Write([]byte("{}"))
	})
	m.kind = "Jobs"
	m.push(dialog{kind: "mutation", ops: []mutation{{kind: "Jobs", cluster: m.cluster, verb: "delete", namespace: "default", name: "job", uid: "abc", version: "42"}}, fields: []control{entry("Type DELETE", "DELETE")}, focus: 1})
	if r := m.submitMutation()().(mutationResult); r.err != nil || r.count != 1 {
		t.Fatal(r)
	}
}

func TestFailedEditKeepsText(t *testing.T) {
	changed := strings.Replace(editable, "old", "new", 1)
	for name, e := range map[string]struct {
		text string
		err  error
	}{"invalid YAML": {changed + "bad: [\n", nil}, "changed identity": {strings.Replace(changed, "web", "other", 1), nil}, "editor failure": {changed, errors.New("exit status 1")}} {
		m := liveModel(t, http.NotFound)
		msg := configMapEdit(m, e.text)
		msg.err = e.err
		send(m, msg)
		if len(m.dialogs) != 1 || m.topDialog().kind != "editRetry" || m.topDialog().draft.updated != e.text {
			t.Errorf("%s lost the edit", name)
		}
		if m.submit() == nil {
			t.Errorf("%s did not reopen the editor", name)
		}
	}
}

func TestRejectedEditKeepsTextAndTarget(t *testing.T) {
	calls := 0
	m := liveModel(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Method != "PUT" || r.URL.Path != "/api/v1/namespaces/default/configmaps/web" {
			t.Error("wrong target", r.Method, r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusConflict)
		json.NewEncoder(w).Encode(apierrors.NewConflict(schema.GroupResource{Resource: "configmaps"}, "web", errors.New("modified")).Status())
	})
	changed := strings.Replace(editable, "old", "new", 1)
	// The current view is a pod inspector. The edit still targets its ConfigMap.
	keys(m, "y")
	for range 2 {
		send(m, configMapEdit(m, changed))
		if m.topDialog().kind != "mutation" {
			t.Fatal("no review", m.topDialog().lines)
		}
		send(m, m.submitMutation()())
		d := m.topDialog()
		if m.writing || d.kind != "editRetry" || d.draft.updated != changed || !strings.Contains(strings.Join(d.lines, " "), "changed on the server") {
			t.Fatalf("rejected edit lost: %+v", d)
		}
		m.dialogs = nil
	}
	if calls != 2 {
		t.Fatal(calls)
	}
}

func TestReadEditKeepsTextWhenFileIsGone(t *testing.T) {
	path := filepath.Join(t.TempDir(), "edit.yaml")
	if e := readEdit(mutation{}, "a", "draft", path, nil); e.updated != "draft" || e.err == nil {
		t.Fatalf("%+v", e)
	}
	if err := os.WriteFile(path, []byte("typed"), 0600); err != nil {
		t.Fatal(err)
	}
	if e := readEdit(mutation{}, "a", "draft", path, errors.New("exit 1")); e.updated != "typed" || e.err == nil {
		t.Fatalf("%+v", e)
	}
}

func TestQuitNeedsDeliberateKey(t *testing.T) {
	ctrlQ := tea.KeyMsg{Type: tea.KeyCtrlQ}
	for _, page := range []string{"", "y", "d", "l"} {
		m := demoModel()
		if page != "" {
			keys(m, page)
		}
		if isQuit(m.update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("q")})) || m.notice != quitHint {
			t.Errorf("page %q: q must only show the hint", page)
		}
		if !isQuit(m.update(ctrlQ)) {
			t.Errorf("page %q: Ctrl+Q did not quit", page)
		}
	}
	m := demoModel()
	m.width = 120
	keys(m, "l")
	_, bottom := m.inspectorKeys()
	if !strings.Contains(bottom, "End follow") {
		t.Fatal(bottom)
	}
	keys(m, "esc", "y")
	_, bottom = m.inspectorKeys()
	for _, b := range stripButtons("m menu  "+bottom, m.width-1) {
		if b.name == "Ctrl+Q" {
			if isQuit(m.clickStrip(b.x, m.height-1)) || m.notice != quitHint {
				t.Fatal("click quit the session")
			}
			return
		}
	}
	t.Fatal("no quit label")
}

func TestQuitConfirmsWhenWorkIsAtRisk(t *testing.T) {
	ctrlQ := tea.KeyMsg{Type: tea.KeyCtrlQ}
	writing := demoModel()
	writing.writing = true
	draft := liveModel(t, http.NotFound)
	send(draft, configMapEdit(draft, "bad: ["))
	review := liveModel(t, http.NotFound)
	send(review, configMapEdit(review, strings.Replace(editable, "old", "new", 1)))
	for name, m := range map[string]*model{"write": writing, "draft": draft, "review": review} {
		before := len(m.dialogs)
		for range 2 {
			if isQuit(m.update(ctrlQ)) || len(m.dialogs) != before+1 {
				t.Fatalf("%s: quit without one confirmation", name)
			}
		}
		if isQuit(m.update(tea.KeyMsg{Type: tea.KeyEnter})) || len(m.dialogs) != before {
			t.Fatalf("%s: Cancel must have the focus", name)
		}
		m.update(ctrlQ)
		m.update(tea.KeyMsg{Type: tea.KeyShiftTab})
		if !isQuit(m.update(tea.KeyMsg{Type: tea.KeyEnter})) {
			t.Fatalf("%s: confirmed quit did nothing", name)
		}
	}
}

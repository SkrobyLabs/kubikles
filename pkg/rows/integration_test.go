package rows

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/metadata"

	"kubikles/pkg/store"
)

type fakeClients struct{ cs *fake.Clientset }

func (f fakeClients) Kube(string) (kubernetes.Interface, error) { return f.cs, nil }
func (f fakeClients) Dynamic(string) (dynamic.Interface, error) {
	return nil, fmt.Errorf("no dynamic client")
}
func (f fakeClients) Metadata(string) (metadata.Interface, error) { return nil, store.ErrNoMetadata }

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// Views over the real store: a Table-needing type degrades to full objects on a fake clientset,
// and the secret spec must read type and key count from either representation.
func TestViewsOverRealStore(t *testing.T) {
	secret := func(ns, name string, typ corev1.SecretType, keys int) *corev1.Secret {
		s := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: name}, Type: typ}
		if keys > 0 {
			s.Data = map[string][]byte{}
		}
		for i := 0; i < keys; i++ {
			s.Data[fmt.Sprintf("k%d", i)] = []byte("v")
		}
		return s
	}
	cs := fake.NewSimpleClientset(
		secret("default", "tls-a", corev1.SecretTypeTLS, 2),
		secret("default", "sh.helm.release.v1.x.v1", HelmReleaseSecretType, 1),
		secret("prod", "plain", corev1.SecretTypeOpaque, 0),
	)
	sm := store.New(fakeClients{cs}, store.Options{})
	t.Cleanup(sm.Close)
	m := NewManager(Config{Provider: StoreProvider{M: sm}, Context: func() string { return "c" }, NoJanitor: true})
	t.Cleanup(m.Close)

	res, err := m.Open(ViewSpec{ViewID: "s", ClientToken: "t", Type: "secrets", Namespaces: []string{"*"}, Hide: []string{"helm"}, Sort: SortSpec{Key: "name", Dir: "asc"},
		// The columns the list shows by default: no size, so the view stays on the Table shard.
		Columns: []string{"name", "namespace", "type", "age", "keys"}})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "secrets view complete", func() bool {
		st, _ := m.State("s")
		return st.Phase == PhaseComplete && st.Total == 2
	})
	w, err := m.Window("s", 0, 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(w.Order) != 2 {
		t.Fatalf("order %v", w.Order)
	}
	if !w.State.Degraded {
		t.Fatalf("a Table shard on a fake clientset must report that it degraded to full objects: %+v", w.State)
	}
	idx := map[string]int{}
	for i, c := range res.Columns {
		idx[c] = i
	}
	for _, row := range w.Rows {
		switch row.Name {
		case "tls-a":
			if row.C[idx["type"]] != "kubernetes.io/tls" || row.C[idx["keys"]] != float64(2) {
				t.Errorf("tls-a cells %v", row.C)
			}
		case "plain":
			if row.C[idx["keys"]] != float64(0) {
				t.Errorf("plain cells %v", row.C)
			}
		default:
			t.Errorf("unexpected row %s (helm secrets must be hidden)", row.Name)
		}
	}

	// Live change flows through the real store into the open view.
	if _, err := cs.CoreV1().Secrets("default").Create(context.Background(), secret("default", "late", corev1.SecretTypeOpaque, 3), metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "late secret", func() bool {
		st, _ := m.State("s")
		return st.Total == 3
	})
	if err := cs.CoreV1().Secrets("prod").Delete(context.Background(), "plain", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "delete applied", func() bool {
		st, _ := m.State("s")
		return st.Total == 2
	})

	// Search runs over the fields both representations carry.
	q := "type:tls"
	if _, err := m.Update("s", ViewPatch{Search: &q}); err != nil {
		t.Fatal(err)
	}
	w, _ = m.Window("s", 0, 10, 0)
	if len(w.Order) != 1 || len(w.Rows) != 1 {
		t.Fatalf("search order %v", w.Order)
	}
	for _, row := range w.Rows {
		if row.Name != "tls-a" {
			t.Fatalf("search matched %s", row.Name)
		}
	}

	// Closing releases the shard lease; the store then lingers it, and Reset closes everything.
	m.Reset("context")
	sm.Reset()
	if _, err := m.Window("s", 0, 1, 0); err != ErrViewNotFound {
		t.Fatalf("after reset: %v", err)
	}
}

func TestNamespacesViewOverRealStore(t *testing.T) {
	cs := fake.NewSimpleClientset(
		&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "b"}, Status: corev1.NamespaceStatus{Phase: corev1.NamespaceActive}},
		&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "a"}, Status: corev1.NamespaceStatus{Phase: corev1.NamespaceTerminating}},
	)
	sm := store.New(fakeClients{cs}, store.Options{})
	t.Cleanup(sm.Close)
	m := NewManager(Config{Provider: StoreProvider{M: sm}, Context: func() string { return "c" }, NoJanitor: true})
	t.Cleanup(m.Close)
	if _, err := m.Open(ViewSpec{ViewID: "n", ClientToken: "t", Type: "namespaces", Namespaces: []string{"ignored"}, Sort: SortSpec{Key: "name", Dir: "desc"}}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "namespaces", func() bool { st, _ := m.State("n"); return st.Total == 2 && st.Phase == PhaseComplete })
	f, err := m.Facet("n", "status")
	if err != nil || !reflect.DeepEqual(f.Values, []string{"Active", "Terminating"}) {
		t.Fatalf("facet %+v %v", f, err)
	}
	refs, _, _ := m.Refs("n", 0, 0, 0)
	if len(refs) != 2 || refs[0].Name != "b" {
		t.Fatalf("refs %v", refs)
	}
}

// The secret size needs the data: a view that reads it holds full objects, the default one stays
// on the Table shard, and the data never travels in a cell, only the sum of the encoded lengths.
func TestSecretSizeViewUpgradesToFullObjects(t *testing.T) {
	sec := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Namespace: "default", Name: "pw"},
		Type:       corev1.SecretTypeOpaque,
		Data:       map[string][]byte{"a": []byte("hunter2-secret-value"), "b": []byte("xy")},
	}
	cs := fake.NewSimpleClientset(sec)
	sm := store.New(fakeClients{cs}, store.Options{})
	t.Cleanup(sm.Close)
	rec := &hintRecorder{inner: StoreProvider{M: sm}}
	m := NewManager(Config{Provider: rec, Context: func() string { return "c" }, NoJanitor: true})
	t.Cleanup(m.Close)

	base := []string{"name", "namespace", "type", "age", "keys"}
	if _, err := m.Open(ViewSpec{ViewID: "z", ClientToken: "t", Type: "secrets", Namespaces: []string{"*"}, Columns: base}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "view complete", func() bool { st, _ := m.State("z"); return st.Phase == PhaseComplete && st.Total == 1 })
	if got := rec.modes(); !reflect.DeepEqual(got, []store.Mode{store.ModeTable}) {
		t.Fatalf("without the size column the view asks for the Table shard: %v", got)
	}

	cols := append(append([]string(nil), base...), "size")
	if _, err := m.Update("z", ViewPatch{Columns: &cols}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "view complete", func() bool { st, _ := m.State("z"); return st.Phase == PhaseComplete && st.Total == 1 })
	if got := rec.modes(); got[len(got)-1] != store.ModeFull {
		t.Fatalf("showing the size column must re-acquire the shard as full objects: %v", got)
	}
	w, err := m.Window("z", 0, 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	want := float64(base64.StdEncoding.EncodedLen(len("hunter2-secret-value")) + base64.StdEncoding.EncodedLen(len("xy")))
	for _, row := range w.Rows {
		if got := row.C[len(row.C)-1]; got != want {
			t.Fatalf("size cell %v, want %v (cells %v)", got, want, row.C)
		}
		for _, c := range row.C {
			if s, ok := c.(string); ok && (strings.Contains(s, "hunter2") || strings.Contains(s, base64.StdEncoding.EncodeToString([]byte("hunter2-secret-value")))) {
				t.Fatalf("a secret value reached a cell: %v", row.C)
			}
		}
	}
	b, _ := json.Marshal(w)
	if strings.Contains(string(b), "hunter2") || strings.Contains(string(b), base64.StdEncoding.EncodeToString([]byte("xy"))) {
		t.Fatalf("a secret value reached the window: %s", b)
	}
}

// hintRecorder remembers the store mode of every lease a view acquires.
type hintRecorder struct {
	inner Provider
	mu    sync.Mutex
	got   []store.Mode
}

func (h *hintRecorder) Acquire(key store.Key, hint store.Hint) (Lease, error) {
	h.mu.Lock()
	h.got = append(h.got, hint.Mode)
	h.mu.Unlock()
	return h.inner.Acquire(key, hint)
}

func (h *hintRecorder) modes() []store.Mode {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]store.Mode(nil), h.got...)
}

func TestSecretNeedsDataOnlyForSize(t *testing.T) {
	cases := []struct {
		name string
		vs   ViewSpec
		want store.Mode
	}{
		{"default columns", ViewSpec{Columns: []string{"name", "type", "keys"}}, store.ModeTable},
		{"size shown", ViewSpec{Columns: []string{"name", "size"}}, store.ModeFull},
		{"all columns", ViewSpec{}, store.ModeFull},
		{"sorted by size", ViewSpec{Columns: []string{"name"}, Sort: SortSpec{Key: "size", Dir: "desc"}}, store.ModeFull},
		{"filtered by size", ViewSpec{Columns: []string{"name"}, ColumnFilters: []ColumnFilterSpec{{Col: "size", Type: "select"}}}, store.ModeFull},
	}
	spec, _ := Lookup("secrets")
	for _, c := range cases {
		if got := spec.ModeFor(c.vs); got != c.want {
			t.Errorf("%s: mode %v, want %v", c.name, got, c.want)
		}
	}
}

// While the shard is still a Table shard (no data), the size is empty, not 0, and sorting or
// filtering by it cannot rank rows by a wrong number.
func TestSecretSizeIsEmptyWithoutData(t *testing.T) {
	spec, _ := Lookup("secrets")
	pm := &metav1.PartialObjectMetadata{ObjectMeta: metav1.ObjectMeta{Namespace: "ns", Name: "s", UID: "u"}}
	r := NewRow(&store.Entry{UID: "u", Namespace: "ns", Name: "s", Obj: pm, Cells: []interface{}{"s", "Opaque", float64(3), "1d"}},
		map[string]int{"Name": 0, "Type": 1, "Data": 2, "Age": 3}, time.Now())
	if got := spec.Column("size").Cell(&r); got != nil {
		t.Fatalf("size without data = %v, want null", got)
	}
	full := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Namespace: "ns", Name: "s", UID: "u"}, Data: map[string][]byte{"k": []byte("abc")}}
	r = NewRow(&store.Entry{UID: "u", Namespace: "ns", Name: "s", Obj: full}, nil, time.Now())
	if got := spec.Column("size").Cell(&r); got != float64(4) {
		t.Fatalf("size with data = %v, want 4", got)
	}
}

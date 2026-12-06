package rows

import (
	"reflect"
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"

	"kubikles/pkg/store"
)

func widget(name string, spec map[string]interface{}) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]interface{}{
		"apiVersion": "cert.io/v1", "kind": "Cert",
		"metadata": map[string]interface{}{"name": name, "namespace": "ns", "uid": "u-" + name, "resourceVersion": "1", "creationTimestamp": "2024-01-02T03:04:05Z"},
		"spec":     spec,
	}}
}

// Printer columns sort by their type in the windowed list (the legacy list sorted all of them as
// text): numbers numerically, booleans false before true, dates by instant, and a missing value
// before every value ascending.
func TestCustomResourcePrinterColumnsSortByType(t *testing.T) {
	objs := []*unstructured.Unstructured{
		widget("nine", map[string]interface{}{"count": int64(9), "ratio": 0.5, "on": true, "at": "2025-01-02T12:00:00Z", "label": "b"}),
		widget("ten", map[string]interface{}{"count": int64(10), "ratio": 0.25, "on": false, "at": "2025-01-02T12:00:00.5Z", "label": "a"}),
		widget("hundred", map[string]interface{}{"count": "100", "ratio": "12.5", "on": "True", "at": "2025-01-02T15:00:00+05:00", "label": "c"}),
		widget("missing", map[string]interface{}{}),
		widget("negative", map[string]interface{}{"count": int64(-3), "ratio": float64(-1), "on": "false", "at": "2024-12-31T23:59:59Z", "label": "B"}),
	}
	var rt []runtime.Object
	for _, o := range objs {
		rt = append(rt, o)
	}
	gvr := schema.GroupVersionResource{Group: "cert.io", Version: "v1", Resource: "certs"}
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{gvr: "CertList"}, rt...)
	sm := store.New(crdClients{dyn: dyn}, store.Options{})
	t.Cleanup(sm.Close)
	m := NewManager(Config{
		Provider: StoreProvider{M: sm}, Context: func() string { return "c" }, NoJanitor: true,
		CRD: staticResolver{info: CRDInfo{Namespaced: true, Columns: []PrinterColumn{
			{Name: "Count", Type: "integer", JSONPath: ".spec.count"},
			{Name: "Ratio", Type: "number", JSONPath: ".spec.ratio"},
			{Name: "On", Type: "boolean", JSONPath: ".spec.on"},
			{Name: "At", Type: "date", JSONPath: ".spec.at"},
			{Name: "Label", Type: "string", JSONPath: ".spec.label"},
		}}},
	})
	t.Cleanup(m.Close)
	res, err := m.Open(ViewSpec{ViewID: "w", ClientToken: "t", Type: "crd:cert.io/v1/certs", Namespaces: []string{"*"}, Sort: SortSpec{Key: "name", Dir: "asc"}})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "rows", func() bool { st, _ := m.State("w"); return st.Total == len(objs) && st.Phase == PhaseComplete })

	order := func(key, dir string) []string {
		t.Helper()
		if _, err := m.Update("w", ViewPatch{Sort: &SortSpec{Key: key, Dir: dir}}); err != nil {
			t.Fatal(err)
		}
		w, err := m.Window(res.ViewID, 0, 20, 0)
		if err != nil {
			t.Fatal(err)
		}
		out := make([]string, len(w.Order))
		for i, uid := range w.Order {
			out[i] = w.Rows[uid].Name
		}
		return out
	}
	reverse := func(s []string) []string {
		out := make([]string, len(s))
		for i, v := range s {
			out[len(s)-1-i] = v
		}
		return out
	}
	got := order("count", "asc")
	if want := []string{"missing", "negative", "nine", "ten", "hundred"}; !reflect.DeepEqual(got, want) {
		t.Errorf("count asc = %v, want %v", got, want)
	}
	if got, want := order("count", "desc"), reverse([]string{"missing", "negative", "nine", "ten", "hundred"}); !reflect.DeepEqual(got, want) {
		t.Errorf("count desc = %v, want %v", got, want)
	}
	if got, want := order("ratio", "asc"), []string{"missing", "negative", "ten", "nine", "hundred"}; !reflect.DeepEqual(got, want) {
		t.Errorf("ratio asc = %v, want %v", got, want)
	}
	// Booleans: false (ten, negative) before true (nine, hundred); within a value the newest
	// creation wins and the name breaks the tie (all created together here).
	onAsc := order("on", "asc")
	if onAsc[0] != "missing" || !sameSet(onAsc[1:3], []string{"ten", "negative"}) || !sameSet(onAsc[3:], []string{"nine", "hundred"}) {
		t.Errorf("on asc = %v", onAsc)
	}
	// Dates: by instant, and the sub-second difference between the two 12:00:00 values counts.
	if got, want := order("at", "asc"), []string{"missing", "negative", "hundred", "nine", "ten"}; !reflect.DeepEqual(got, want) {
		t.Errorf("at asc = %v, want %v", got, want)
	}
	if got, want := order("label", "asc"), []string{"missing", "negative", "ten", "nine", "hundred"}; !reflect.DeepEqual(got, want) {
		t.Errorf("label asc = %v, want %v", got, want)
	}
}

func sameSet(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	seen := map[string]int{}
	for _, v := range a {
		seen[v]++
	}
	for _, v := range b {
		seen[v]--
	}
	for _, n := range seen {
		if n != 0 {
			return false
		}
	}
	return true
}

// A date column shows and filters the timestamp text the object has; only the order uses the instant.
func TestDateColumnKeepsTheOriginalText(t *testing.T) {
	spec := GenericCRDSpec(certDesc, []PrinterColumn{{Name: "At", Type: "date", JSONPath: ".spec.at"}})
	col := spec.Column("at")
	for _, text := range []string{"2025-01-02T15:00:00+05:00", "2025-01-02T12:00:00.500000Z", "yesterday"} {
		r := rowOf(widget("w", map[string]interface{}{"at": text}))
		if got := col.Cell(&r); got != text {
			t.Errorf("cell %v, want the original %q", got, text)
		}
	}
	a, b := rowOf(widget("a", map[string]interface{}{"at": "2025-01-02T15:00:00+05:00"})), rowOf(widget("b", map[string]interface{}{"at": "2025-01-02T11:00:00Z"}))
	ka, kb := col.SortKey(&a).(float64), col.SortKey(&b).(float64)
	if !(ka < kb) {
		t.Errorf("the +05:00 timestamp (10:00Z) must sort before 11:00Z: %v %v", ka, kb)
	}
	if bad := rowOf(widget("c", map[string]interface{}{"at": "yesterday"})); col.SortKey(&bad) != nil {
		t.Error("a value that is not a timestamp orders as empty")
	}
}

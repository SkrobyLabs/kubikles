package rows

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"

	"kubikles/pkg/store"
)

func crdDefinition(name, group, kind, scope string, versions ...map[string]interface{}) *unstructured.Unstructured {
	vs := make([]interface{}, len(versions))
	for i, v := range versions {
		vs[i] = v
	}
	return &unstructured.Unstructured{Object: map[string]interface{}{
		"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinition",
		"metadata": map[string]interface{}{"name": name, "uid": "u-" + name, "resourceVersion": "1", "creationTimestamp": "2024-01-02T03:04:05Z"},
		"spec": map[string]interface{}{
			"group": group, "scope": scope,
			"names":      map[string]interface{}{"kind": kind, "plural": strings.ToLower(kind) + "s", "singular": strings.ToLower(kind)},
			"conversion": map[string]interface{}{"strategy": "None"},
			"versions":   vs,
		},
		"status": map[string]interface{}{"conditions": []interface{}{map[string]interface{}{"type": "Established", "status": "True"}}},
	}}
}

// version builds a CRD version carrying a large schema, which the store must not keep.
func crdVersionWithSchema(name string, served, storage bool) map[string]interface{} {
	return map[string]interface{}{
		"name": name, "served": served, "storage": storage,
		"schema":                   map[string]interface{}{"openAPIV3Schema": map[string]interface{}{"type": "object", "description": strings.Repeat("big ", 5000)}},
		"subresources":             map[string]interface{}{"status": map[string]interface{}{}},
		"additionalPrinterColumns": []interface{}{map[string]interface{}{"name": "Ready", "type": "string", "jsonPath": ".status.ready"}},
	}
}

func crdDefinitionsDynamic(objs ...*unstructured.Unstructured) *dynamicfake.FakeDynamicClient {
	var rt []runtime.Object
	for _, o := range objs {
		rt = append(rt, o)
	}
	gvr := schema.GroupVersionResource{Group: "apiextensions.k8s.io", Version: "v1", Resource: "customresourcedefinitions"}
	return dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(),
		map[schema.GroupVersionResource]string{gvr: "CustomResourceDefinitionList"}, rt...)
}

// The definitions list is a view over the store's trimmed definitions: kind, group, storage
// version and scope sort and filter like the legacy columns, the version schemas never reach the
// shard, and the shard never answers an object lookup.
func TestCRDefinitionsViewOverTrimmedStore(t *testing.T) {
	dyn := crdDefinitionsDynamic(
		crdDefinition("widgets.example.io", "example.io", "Widget", "Namespaced", crdVersionWithSchema("v1", true, true), crdVersionWithSchema("v1beta1", true, false)),
		crdDefinition("gadgets.example.io", "example.io", "Gadget", "Cluster", crdVersionWithSchema("v2", true, true)),
	)
	sm := store.New(crdClients{dyn: dyn}, store.Options{})
	t.Cleanup(sm.Close)
	m := NewManager(Config{Provider: StoreProvider{M: sm}, Context: func() string { return "c" }, NoJanitor: true})
	t.Cleanup(m.Close)

	res, err := m.Open(ViewSpec{ViewID: "d", ClientToken: "t", Type: CRDefinitionsType, Sort: SortSpec{Key: "resource", Dir: "asc"}})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "definitions", func() bool { st, _ := m.State("d"); return st.Total == 2 && st.Phase == PhaseComplete })
	w, err := m.Window("d", 0, 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	idx := map[string]int{}
	for i, c := range res.Columns {
		idx[c] = i
	}
	if len(w.Order) != 2 || w.Order[0] != "u-gadgets.example.io" {
		t.Fatalf("order %v (sorted by kind)", w.Order)
	}
	widget := w.Rows["u-widgets.example.io"]
	if widget.C[idx["resource"]] != "Widget" || widget.C[idx["group"]] != "example.io" || widget.C[idx["version"]] != "v1" ||
		widget.C[idx["scope"]] != "Namespaced" || widget.C[idx["versionBadges"]] != `[["v1","storage"],["v1beta1","served"]]` {
		t.Fatalf("widget cells %v", widget.C)
	}

	// Filter by scope through the column filter engine.
	if _, err := m.Update("d", ViewPatch{ColumnFilters: &[]ColumnFilterSpec{{Col: "scope", Type: "select", Values: []string{"Cluster"}}}}); err != nil {
		t.Fatal(err)
	}
	if st, _ := m.State("d"); st.Filtered != 1 {
		t.Fatalf("filtered %d", st.Filtered)
	}

	// The shard holds the trimmed definition only, and refuses to answer object lookups.
	var found bool
	for _, sh := range sm.Stats().Shards {
		if sh.Type == store.CRDDefinitionType {
			found = true
			if sh.Mode != "full" || sh.EstimatedBytes > 20_000 {
				t.Fatalf("shard %+v: schemas must not be stored", sh)
			}
		}
	}
	if !found {
		t.Fatal("no definitions shard")
	}
	if _, _, ok := sm.Lookup(store.Key{Context: "c", Type: store.CRDDefinitionType}, "", "widgets.example.io", "u-widgets.example.io"); ok {
		t.Fatal("a trimmed definitions shard must not answer lookups")
	}
	b, _ := json.Marshal(w)
	if strings.Contains(string(b), "big big") || strings.Contains(string(b), "openAPIV3Schema") {
		t.Fatal("a schema reached the window")
	}

	// A definition created later flows in through the watch.
	if _, err := dyn.Resource(schema.GroupVersionResource{Group: "apiextensions.k8s.io", Version: "v1", Resource: "customresourcedefinitions"}).
		Create(context.Background(), crdDefinition("zeta.example.io", "example.io", "Zeta", "Cluster", crdVersionWithSchema("v1", true, true)), metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "late definition", func() bool { st, _ := m.State("d"); return st.Filtered == 2 })
}

func TestCRDefinitionVersionBadgesFollowTheLegacyOrder(t *testing.T) {
	u := crdDefinition("x.example.io", "example.io", "X", "Namespaced",
		map[string]interface{}{"name": "v3", "served": true},
		map[string]interface{}{"name": "v1", "served": true, "storage": true, "deprecated": true},
		map[string]interface{}{"name": "v2", "served": true, "deprecated": true},
		map[string]interface{}{"name": "v0", "served": false},
	)
	r := rowOf(u)
	// storage first; then plain served; then every served deprecated version, the storage one again.
	want := `[["v1","storage"],["v3","served"],["v1","storage"],["v2","deprecated"]]`
	if got := crdVersionBadges(&r); !reflect.DeepEqual(got, want) {
		t.Fatalf("badges %s, want %s", got, want)
	}
}

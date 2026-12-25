package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/dynamic"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	kubernetesfake "k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
	k8stesting "k8s.io/client-go/testing"
)

func TestDiscoverCompanionKindsInventoryCRDsAndWarnings(t *testing.T) {
	crdGVR := schema.GroupVersionResource{Group: "apiextensions.k8s.io", Version: "v1", Resource: "customresourcedefinitions"}
	crd := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinition", "metadata": map[string]any{"name": "widgets.example.test"},
		"spec": map[string]any{"group": "example.test", "names": map[string]any{"plural": "widgets", "kind": "Widget"}, "scope": "Namespaced", "versions": []any{map[string]any{"name": "v1", "served": true}, map[string]any{"name": "v1beta1", "served": true}}},
	}}
	clusterCRD := crd.DeepCopy()
	clusterCRD.SetName("clusterwidgets.example.test")
	_ = unstructured.SetNestedField(clusterCRD.Object, "clusterwidgets", "spec", "names", "plural")
	_ = unstructured.SetNestedField(clusterCRD.Object, "ClusterWidget", "spec", "names", "kind")
	_ = unstructured.SetNestedField(clusterCRD.Object, "Cluster", "spec", "scope")
	dynamic := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{crdGVR: "CustomResourceDefinitionList"}, crd, clusterCRD)
	server := companionDiscoveryServer(t, false)
	counts := map[string]int{}
	upstream := server.Config.Handler
	counted := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { counts[r.URL.Path]++; upstream.ServeHTTP(w, r) }))
	defer counted.Close()

	defer server.Close()
	clients := &CompanionClients{Dynamic: dynamic, Discovery: discovery.NewDiscoveryClientForConfigOrDie(&rest.Config{Host: counted.URL})}
	kinds, warnings, err := DiscoverCompanionKinds(context.Background(), clients)
	if err != nil {
		t.Fatalf("discover kinds: %v", err)
	}
	for path, count := range counts {
		if count != 1 {
			t.Errorf("discovery fetched %s %d times", path, count)
		}
	}
	if len(warnings) != 0 {
		t.Fatalf("unexpected warnings: %#v", warnings)
	}
	want := make(map[string]struct{}, len(companionBuiltins)+2)
	for _, builtin := range companionBuiltins {
		want[builtin.group+"/"+builtin.resource] = struct{}{}
	}
	want["example.test/widgets"] = struct{}{}
	want["example.test/clusterwidgets"] = struct{}{}
	got := make(map[string]CompanionKind, len(kinds))
	for _, kind := range kinds {
		got[kind.GVR.Group+"/"+kind.GVR.Resource] = kind
	}
	if len(got) != len(want) {
		t.Fatalf("catalog size = %d, want %d: %#v", len(got), len(want), got)
	}
	for key := range want {
		if _, ok := got[key]; !ok {
			t.Errorf("catalog omitted allowlisted %s", key)
		}
	}
	if custom := got["example.test/widgets"]; custom.GVR.Version != "v1" || !custom.Namespaced || custom.Kind != "Widget" {
		t.Fatalf("custom kind = %#v", custom)
	}
	if custom := got["example.test/clusterwidgets"]; custom.Namespaced || custom.Kind != "ClusterWidget" {
		t.Fatalf("cluster custom kind = %#v", custom)
	}
	for _, disallowed := range []string{"/replicationcontrollers", "events.k8s.io/events", "aggregate.test/gadgets"} {
		if _, ok := got[disallowed]; ok {
			t.Errorf("catalog admitted %s", disallowed)
		}
	}
	if !sort.SliceIsSorted(kinds, func(i, j int) bool {
		if kinds[i].Label == kinds[j].Label {
			return kinds[i].GVR.String() < kinds[j].GVR.String()
		}
		return kinds[i].Label < kinds[j].Label
	}) {
		t.Fatal("catalog was not sorted by label and GVR")
	}
}

func TestDiscoverCompanionKindsReportsPartialAndCustomDiscoveryFailures(t *testing.T) {
	server := companionDiscoveryServer(t, true)
	defer server.Close()
	crdGVR := schema.GroupVersionResource{Group: "apiextensions.k8s.io", Version: "v1", Resource: "customresourcedefinitions"}
	dynamic := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{crdGVR: "CustomResourceDefinitionList"})
	dynamic.PrependReactor("list", "customresourcedefinitions", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("forbidden raw credential detail")
	})
	clients := &CompanionClients{Dynamic: dynamic, Discovery: discovery.NewDiscoveryClientForConfigOrDie(&rest.Config{Host: server.URL})}
	kinds, warnings, err := DiscoverCompanionKinds(context.Background(), clients)
	if err != nil {
		t.Fatalf("partial discovery failed whole catalog: %v", err)
	}
	if len(kinds) == 0 {
		t.Fatal("partial discovery returned an empty catalog")
	}
	got := map[string]string{}
	for _, warning := range warnings {
		got[warning.Code] = warning.Message
	}
	if got["partial_discovery"] != "some Kubernetes resource types are unavailable" || got["custom_discovery_unavailable"] != "custom resource discovery is unavailable" {
		t.Fatalf("warnings = %#v", warnings)
	}
}

func TestDiscoverCompanionKindsFailsWhenTopLevelDiscoveryFails(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "token=secret", http.StatusForbidden) }))
	defer server.Close()
	clients := &CompanionClients{Dynamic: dynamicfake.NewSimpleDynamicClient(runtime.NewScheme()), Discovery: discovery.NewDiscoveryClientForConfigOrDie(&rest.Config{Host: server.URL})}
	if _, _, err := DiscoverCompanionKinds(context.Background(), clients); err == nil {
		t.Fatal("top-level discovery failure became an empty success")
	}
}

func TestDiscoverCompanionKindsRequiresGetAndListAndChoosesReadableVersion(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api":
			_ = json.NewEncoder(w).Encode(metav1.APIVersions{Versions: []string{"v1"}})
		case "/apis":
			_ = json.NewEncoder(w).Encode(metav1.APIGroupList{Groups: []metav1.APIGroup{{Name: "apps", Versions: []metav1.GroupVersionForDiscovery{{GroupVersion: "apps/v2", Version: "v2"}, {GroupVersion: "apps/v1", Version: "v1"}}}}})
		case "/api/v1":
			_ = json.NewEncoder(w).Encode(metav1.APIResourceList{GroupVersion: "v1"})
		case "/apis/apps/v2":
			_ = json.NewEncoder(w).Encode(metav1.APIResourceList{GroupVersion: "apps/v2", APIResources: []metav1.APIResource{{Name: "deployments", Kind: "Deployment", Namespaced: true, Verbs: metav1.Verbs{"list"}}, {Name: "replicasets", Kind: "ReplicaSet", Namespaced: true, Verbs: metav1.Verbs{"get"}}}})
		case "/apis/apps/v1":
			_ = json.NewEncoder(w).Encode(metav1.APIResourceList{GroupVersion: "apps/v1", APIResources: []metav1.APIResource{{Name: "deployments", Kind: "Deployment", Namespaced: true, Verbs: metav1.Verbs{"get", "list"}}, {Name: "deployments/status", Kind: "Deployment", Namespaced: true, Verbs: metav1.Verbs{"get", "list"}}}})
		case "/apis/apiextensions.k8s.io/v1/customresourcedefinitions":
			_ = json.NewEncoder(w).Encode(map[string]any{"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinitionList", "items": []any{}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	clients := &CompanionClients{Dynamic: dynamic.NewForConfigOrDie(&rest.Config{Host: server.URL}), Discovery: discovery.NewDiscoveryClientForConfigOrDie(&rest.Config{Host: server.URL})}
	kinds, _, err := DiscoverCompanionKinds(context.Background(), clients)
	if err != nil {
		t.Fatal(err)
	}
	if len(kinds) != 1 || kinds[0].GVR != (schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}) {
		t.Fatalf("readable catalog = %#v", kinds)
	}
}

func TestCompanionListPagingAndScope(t *testing.T) {
	pods := schema.GroupVersionResource{Version: "v1", Resource: "pods"}
	var paths []string
	var values []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		values = append(values, r.URL.Query().Encode())
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"apiVersion":"v1","kind":"PodList","items":[]}`))
	}))
	defer server.Close()
	clients := &CompanionClients{Dynamic: dynamic.NewForConfigOrDie(&rest.Config{Host: server.URL})}
	namespaced := CompanionKind{GVR: pods, Namespaced: true}
	if _, err := ListCompanionResources(context.Background(), clients, namespaced, "", "opaque-next"); err != nil {
		t.Fatalf("all namespace list: %v", err)
	}
	if _, err := ListCompanionResources(context.Background(), clients, namespaced, "payments", "opaque-second"); err != nil {
		t.Fatalf("namespaced list: %v", err)
	}
	if strings.Join(paths, ",") != "/api/v1/pods,/api/v1/namespaces/payments/pods" || strings.Join(values, ",") != "continue=opaque-next&limit=200,continue=opaque-second&limit=200" {
		t.Fatalf("list calls paths=%#v query=%#v", paths, values)
	}
	if _, err := ListCompanionResources(context.Background(), clients, CompanionKind{GVR: pods}, "payments", ""); err == nil {
		t.Fatal("cluster list accepted namespace")
	}
}

func TestListCompanionNamespacesDrainsPagesAndFailsLaterPage(t *testing.T) {
	t.Run("drains and sorts", func(t *testing.T) {
		typed := kubernetesfake.NewSimpleClientset()
		var options []metav1.ListOptions
		typed.PrependReactor("list", "namespaces", func(action k8stesting.Action) (bool, runtime.Object, error) {
			opts := action.(interface{ GetListOptions() metav1.ListOptions }).GetListOptions()
			options = append(options, opts)
			if opts.Continue == "" {
				return true, &corev1.NamespaceList{Items: []corev1.Namespace{{ObjectMeta: metav1.ObjectMeta{Name: "zeta"}}}, ListMeta: metav1.ListMeta{Continue: "next"}}, nil
			}
			return true, &corev1.NamespaceList{Items: []corev1.Namespace{{ObjectMeta: metav1.ObjectMeta{Name: "alpha"}}}}, nil
		})
		names, err := ListCompanionNamespaces(context.Background(), &CompanionClients{Typed: typed})
		if err != nil || strings.Join(names, ",") != "alpha,zeta" || len(options) != 2 || options[0].Limit != CompanionPageSize || options[1].Continue != "next" {
			t.Fatalf("names=%v options=%#v err=%v", names, options, err)
		}
	})
	t.Run("later page fails", func(t *testing.T) {
		typed := kubernetesfake.NewSimpleClientset()
		typed.PrependReactor("list", "namespaces", func(action k8stesting.Action) (bool, runtime.Object, error) {
			opts := action.(interface{ GetListOptions() metav1.ListOptions }).GetListOptions()
			if opts.Continue == "" {
				return true, &corev1.NamespaceList{ListMeta: metav1.ListMeta{Continue: "next"}}, nil
			}
			return true, nil, errors.New("second page failed")
		})
		if _, err := ListCompanionNamespaces(context.Background(), &CompanionClients{Typed: typed}); err == nil {
			t.Fatal("later namespace page failure became partial success")
		}
	})
}

func companionDiscoveryServer(t *testing.T, failApps bool) *httptest.Server {
	t.Helper()
	groupResources := map[string][]metav1.APIResource{}
	groups := map[string]struct{}{}
	cluster := map[string]bool{"nodes": true, "namespaces": true, "persistentvolumes": true, "priorityclasses": true, "ingressclasses": true, "storageclasses": true, "csidrivers": true, "csinodes": true, "clusterroles": true, "clusterrolebindings": true, "validatingwebhookconfigurations": true, "mutatingwebhookconfigurations": true, "customresourcedefinitions": true}
	for _, builtin := range companionBuiltins {
		groupResources[builtin.group] = append(groupResources[builtin.group], metav1.APIResource{Name: builtin.resource, Kind: strings.TrimSuffix(builtin.label, "s"), Namespaced: !cluster[builtin.resource], Verbs: metav1.Verbs{"get", "list"}})
		if builtin.group != "" {
			groups[builtin.group] = struct{}{}
		}
	}
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		var value any
		switch r.URL.Path {
		case "/api":
			value = &metav1.APIVersions{Versions: []string{"v1"}}
		case "/apis":
			list := metav1.APIGroupList{}
			for group := range groups {
				list.Groups = append(list.Groups, metav1.APIGroup{Name: group, Versions: []metav1.GroupVersionForDiscovery{{GroupVersion: group + "/v1", Version: "v1"}}})
			}
			list.Groups = append(list.Groups, metav1.APIGroup{Name: "events.k8s.io", Versions: []metav1.GroupVersionForDiscovery{{GroupVersion: "events.k8s.io/v1", Version: "v1"}}}, metav1.APIGroup{Name: "aggregate.test", Versions: []metav1.GroupVersionForDiscovery{{GroupVersion: "aggregate.test/v1", Version: "v1"}}})
			value = &list
		case "/api/v1":
			value = &metav1.APIResourceList{GroupVersion: "v1", APIResources: append(groupResources[""], metav1.APIResource{Name: "replicationcontrollers", Kind: "ReplicationController", Namespaced: true, Verbs: metav1.Verbs{"get", "list"}})}
		case "/apis/events.k8s.io/v1":
			value = &metav1.APIResourceList{GroupVersion: "events.k8s.io/v1", APIResources: []metav1.APIResource{{Name: "events", Kind: "Event", Namespaced: true, Verbs: metav1.Verbs{"get", "list"}}}}
		case "/apis/aggregate.test/v1":
			value = &metav1.APIResourceList{GroupVersion: "aggregate.test/v1", APIResources: []metav1.APIResource{{Name: "gadgets", Kind: "Gadget", Namespaced: true, Verbs: metav1.Verbs{"get", "list"}}}}
		case "/apis/example.test/v1":
			value = &metav1.APIResourceList{GroupVersion: "example.test/v1", APIResources: []metav1.APIResource{{Name: "widgets", Kind: "Widget", Namespaced: true, Verbs: metav1.Verbs{"get", "list"}}, {Name: "clusterwidgets", Kind: "ClusterWidget", Namespaced: false, Verbs: metav1.Verbs{"get", "list"}}}}
		default:
			if failApps && r.URL.Path == "/apis/apps/v1" {
				http.Error(w, "sensitive upstream detail", http.StatusForbidden)
				return
			}
			for group, resources := range groupResources {
				if group != "" && r.URL.Path == "/apis/"+group+"/v1" {
					value = &metav1.APIResourceList{GroupVersion: group + "/v1", APIResources: resources}
				}
			}
		}
		if value == nil {
			http.NotFound(w, r)
			return
		}
		if err := json.NewEncoder(w).Encode(value); err != nil {
			t.Errorf("encode discovery response: %v", err)
		}
	}))
}

func TestFindCompanionPodDoesNotDiscoverUnrelatedAPIs(t *testing.T) {
	var paths []string
	upstream := companionDiscoveryServer(t, false)
	defer upstream.Close()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		upstream.Config.Handler.ServeHTTP(w, r)
	}))
	defer server.Close()
	// No dynamic client: built-in resolution must not list CRDs.
	clients := &CompanionClients{Discovery: discovery.NewDiscoveryClientForConfigOrDie(&rest.Config{Host: server.URL})}
	kind, found, err := FindCompanionKind(context.Background(), clients, schema.GroupVersionResource{Version: "v1", Resource: "pods"})
	if err != nil || !found || !kind.Namespaced {
		t.Fatalf("kind=%+v found=%v err=%v", kind, found, err)
	}
	if strings.Join(paths, ",") != "/api/v1" {
		t.Fatalf("unrelated discovery calls: %v", paths)
	}
}

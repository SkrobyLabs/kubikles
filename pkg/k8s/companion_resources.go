package k8s

import (
	"context"
	"fmt"
	"sort"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/rest"
)

const CompanionPageSize int64 = 200

// CompanionKind is the server-side allowlisted discovery record. It does not
// contain a config, endpoint, token, or arbitrary discovery path.
type CompanionKind struct {
	GVR        schema.GroupVersionResource
	Kind       string
	Label      string
	Namespaced bool
}

type CompanionWarning struct {
	Code    string
	Message string
}

var companionBuiltins = []struct {
	group, resource, label string
}{
	{"", "nodes", "Nodes"}, {"", "namespaces", "Namespaces"}, {"", "events", "Events"}, {"", "pods", "Pods"}, {"", "configmaps", "ConfigMaps"}, {"", "secrets", "Secrets"}, {"", "resourcequotas", "Resource Quotas"}, {"", "limitranges", "Limit Ranges"}, {"", "services", "Services"}, {"", "endpoints", "Endpoints"}, {"", "persistentvolumeclaims", "PVCs"}, {"", "persistentvolumes", "PVs"}, {"", "serviceaccounts", "Service Accounts"},
	{"apps", "deployments", "Deployments"}, {"apps", "statefulsets", "StatefulSets"}, {"apps", "daemonsets", "DaemonSets"}, {"apps", "replicasets", "ReplicaSets"}, {"batch", "jobs", "Jobs"}, {"batch", "cronjobs", "CronJobs"}, {"scheduling.k8s.io", "priorityclasses", "Priority Classes"}, {"autoscaling", "horizontalpodautoscalers", "HPAs"}, {"policy", "poddisruptionbudgets", "Pod Disruption Budgets"}, {"coordination.k8s.io", "leases", "Leases"}, {"discovery.k8s.io", "endpointslices", "Endpoint Slices"}, {"networking.k8s.io", "ingresses", "Ingresses"}, {"networking.k8s.io", "ingressclasses", "Ingress Classes"}, {"networking.k8s.io", "networkpolicies", "Network Policies"}, {"storage.k8s.io", "storageclasses", "Storage Classes"}, {"storage.k8s.io", "csidrivers", "CSI Drivers"}, {"storage.k8s.io", "csinodes", "CSI Nodes"}, {"rbac.authorization.k8s.io", "roles", "Roles"}, {"rbac.authorization.k8s.io", "clusterroles", "Cluster Roles"}, {"rbac.authorization.k8s.io", "rolebindings", "Role Bindings"}, {"rbac.authorization.k8s.io", "clusterrolebindings", "Cluster Role Bindings"}, {"admissionregistration.k8s.io", "validatingwebhookconfigurations", "Validating Webhooks"}, {"admissionregistration.k8s.io", "mutatingwebhookconfigurations", "Mutating Webhooks"}, {"apiextensions.k8s.io", "customresourcedefinitions", "Custom Resource Definitions"},
}

// DiscoverCompanionKinds intersects the fixed mobile inventory with served
// discovery resources. Discovery remains request-scoped and cancellable.
func DiscoverCompanionKinds(ctx context.Context, clients *CompanionClients) ([]CompanionKind, []CompanionWarning, error) {
	return discoverCompanionKinds(ctx, clients, nil)
}

// FindCompanionKind validates one requested kind without discovering unrelated resources.
func FindCompanionKind(ctx context.Context, clients *CompanionClients, target schema.GroupVersionResource) (CompanionKind, bool, error) {
	kinds, _, err := discoverCompanionKinds(ctx, clients, &target)
	if err != nil {
		return CompanionKind{}, false, err
	}
	for _, kind := range kinds {
		if kind.GVR == target {
			return kind, true, nil
		}
	}
	return CompanionKind{}, false, nil
}

func discoverCompanionKinds(ctx context.Context, clients *CompanionClients, target *schema.GroupVersionResource) ([]CompanionKind, []CompanionWarning, error) {
	restClient, ok := clients.Discovery.(interface{ RESTClient() rest.Interface })
	if !ok || restClient.RESTClient() == nil {
		return nil, nil, fmt.Errorf("companion discovery client is unavailable")
	}
	// Memoize successful and failed group-version reads within this request.
	type discoveryResult struct {
		resources *metav1.APIResourceList
		err       error
	}
	cache := map[string]discoveryResult{}
	load := func(group, version string) (*metav1.APIResourceList, error) {
		path := "/apis/" + group + "/" + version
		if group == "" {
			path = "/api/" + version
		}
		if found, ok := cache[path]; ok {
			return found.resources, found.err
		}
		resources := &metav1.APIResourceList{}
		err := restClient.RESTClient().Get().AbsPath(path).Do(ctx).Into(resources)
		cache[path] = discoveryResult{resources, err}
		return resources, err
	}
	versions := map[string][]string{}
	if target != nil {
		versions[target.Group] = []string{target.Version}
	} else {
		var core metav1.APIVersions
		if err := restClient.RESTClient().Get().AbsPath("/api").Do(ctx).Into(&core); err != nil {
			return nil, nil, err
		}
		var groups metav1.APIGroupList
		if err := restClient.RESTClient().Get().AbsPath("/apis").Do(ctx).Into(&groups); err != nil {
			return nil, nil, err
		}
		versions[""] = core.Versions
		for _, group := range groups.Groups {
			for _, version := range group.Versions {
				versions[group.Name] = append(versions[group.Name], version.Version)
			}
		}
	}
	var result []CompanionKind
	var warnings []CompanionWarning
	builtinTarget := false
	for _, wanted := range companionBuiltins {
		if target != nil && (wanted.group != target.Group || wanted.resource != target.Resource) {
			continue
		}
		builtinTarget = true
		for _, version := range versions[wanted.group] {
			if err := ctx.Err(); err != nil {
				return nil, nil, err
			}
			resources, err := load(wanted.group, version)
			if err != nil {
				if target != nil {
					return nil, nil, err
				}
				warnings = append(warnings, CompanionWarning{Code: "partial_discovery", Message: "some Kubernetes resource types are unavailable"})
				break
			}
			for _, resource := range resources.APIResources {
				if resource.Name != wanted.resource || !hasVerbs(resource.Verbs, "get") || !hasVerbs(resource.Verbs, "list") || containsSlash(resource.Name) {
					continue
				}
				result = append(result, CompanionKind{GVR: schema.GroupVersionResource{Group: wanted.group, Version: version, Resource: wanted.resource}, Kind: resource.Kind, Label: wanted.label, Namespaced: resource.Namespaced})
				break
			}
			if len(result) > 0 && result[len(result)-1].GVR.Group == wanted.group && result[len(result)-1].GVR.Resource == wanted.resource {
				break
			}
		}
	}
	if target == nil || !builtinTarget {
		custom, customWarning := discoverCompanionCustomKinds(ctx, clients, load, target)
		if customWarning != nil {
			warnings = append(warnings, *customWarning)
		} else {
			result = append(result, custom...)
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].Label == result[j].Label {
			return result[i].GVR.String() < result[j].GVR.String()
		}
		return result[i].Label < result[j].Label
	})
	return result, uniqueWarnings(warnings), nil
}

func discoverCompanionCustomKinds(ctx context.Context, clients *CompanionClients, load func(string, string) (*metav1.APIResourceList, error), target *schema.GroupVersionResource) ([]CompanionKind, *CompanionWarning) {
	crdGVR := schema.GroupVersionResource{Group: "apiextensions.k8s.io", Version: "v1", Resource: "customresourcedefinitions"}
	var crds []unstructured.Unstructured
	continueToken := ""
	for {
		list, err := clients.Dynamic.Resource(crdGVR).List(ctx, metav1.ListOptions{Limit: CompanionPageSize, Continue: continueToken})
		if err != nil {
			return nil, &CompanionWarning{Code: "custom_discovery_unavailable", Message: "custom resource discovery is unavailable"}
		}
		crds = append(crds, list.Items...)
		if list.GetContinue() == "" {
			break
		}
		continueToken = list.GetContinue()
	}
	var result []CompanionKind
	for _, crd := range crds {
		group, _, _ := unstructured.NestedString(crd.Object, "spec", "group")
		plural, _, _ := unstructured.NestedString(crd.Object, "spec", "names", "plural")
		kindName, _, _ := unstructured.NestedString(crd.Object, "spec", "names", "kind")
		scope, _, _ := unstructured.NestedString(crd.Object, "spec", "scope")
		versions, _, _ := unstructured.NestedSlice(crd.Object, "spec", "versions")
		if target != nil && (target.Group != group || target.Resource != plural) {
			continue
		}
		if group == "" || plural == "" || kindName == "" {
			continue
		}
		for _, raw := range versions {
			version, _ := raw.(map[string]any)
			served, _ := version["served"].(bool)
			name, _ := version["name"].(string)
			if target != nil && target.Version != name {
				continue
			}
			if !served || name == "" {
				continue
			}
			resources, err := load(group, name)
			if err != nil {
				continue
			}
			for _, resource := range resources.APIResources {
				if resource.Name == plural && !containsSlash(resource.Name) && hasVerbs(resource.Verbs, "get") && hasVerbs(resource.Verbs, "list") {
					result = append(result, CompanionKind{GVR: schema.GroupVersionResource{Group: group, Version: name, Resource: plural}, Kind: kindName, Label: kindName, Namespaced: scope == "Namespaced"})
					break
				}
			}
			if len(result) > 0 && result[len(result)-1].GVR.Group == group && result[len(result)-1].GVR.Resource == plural {
				break
			}
		}
	}
	return result, nil
}

func hasVerbs(verbs metav1.Verbs, want string) bool {
	for _, verb := range verbs {
		if verb == want {
			return true
		}
	}
	return false
}
func containsSlash(v string) bool {
	for _, ch := range v {
		if ch == '/' {
			return true
		}
	}
	return false
}
func uniqueWarnings(in []CompanionWarning) []CompanionWarning {
	seen := make(map[string]struct{}, len(in))
	out := make([]CompanionWarning, 0, len(in))
	for _, warning := range in {
		key := warning.Code + "\x00" + warning.Message
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, warning)
	}
	return out
}

func ListCompanionNamespaces(ctx context.Context, clients *CompanionClients) ([]string, error) {
	var names []string
	continueToken := ""
	for {
		list, err := clients.Typed.CoreV1().Namespaces().List(ctx, metav1.ListOptions{Limit: CompanionPageSize, Continue: continueToken})
		if err != nil {
			return nil, err
		}
		for _, namespace := range list.Items {
			names = append(names, namespace.Name)
		}
		if list.Continue == "" {
			break
		}
		continueToken = list.Continue
	}
	sort.Strings(names)
	return names, nil
}

func ListCompanionResources(ctx context.Context, clients *CompanionClients, kind CompanionKind, namespace, continueToken string) (*unstructured.UnstructuredList, error) {
	if !kind.Namespaced && namespace != "" {
		return nil, fmt.Errorf("cluster resource cannot have namespace")
	}
	resource := clients.Dynamic.Resource(kind.GVR)
	if kind.Namespaced && namespace != "" {
		return resource.Namespace(namespace).List(ctx, metav1.ListOptions{Limit: CompanionPageSize, Continue: continueToken})
	}
	return resource.List(ctx, metav1.ListOptions{Limit: CompanionPageSize, Continue: continueToken})
}

func GetCompanionResource(ctx context.Context, clients *CompanionClients, kind CompanionKind, namespace, name string) (*unstructured.Unstructured, error) {
	if kind.Namespaced && namespace == "" {
		return nil, fmt.Errorf("namespaced resource requires namespace")
	}
	if !kind.Namespaced && namespace != "" {
		return nil, fmt.Errorf("cluster resource cannot have namespace")
	}
	resource := clients.Dynamic.Resource(kind.GVR)
	if kind.Namespaced {
		return resource.Namespace(namespace).Get(ctx, name, metav1.GetOptions{})
	}
	return resource.Get(ctx, name, metav1.GetOptions{})
}

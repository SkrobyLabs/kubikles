package companion

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"unicode/utf8"

	"k8s.io/apimachinery/pkg/runtime/schema"

	"kubikles/pkg/debug"
	"kubikles/pkg/k8s"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

const companionAPI = "/companion/api/v1"

func (e *serviceEpoch) registerResourceRoutes(mux *http.ServeMux) {
	mux.Handle(companionAPI+"/contexts", e.authenticated(http.MethodGet, resourceDiagnostics(http.HandlerFunc(e.handleContexts))))
	mux.Handle(companionAPI+"/scope-access", e.authenticated(http.MethodGet, resourceDiagnostics(http.HandlerFunc(e.handleScopeAccess))))
	mux.Handle(companionAPI+"/namespaces", e.authenticated(http.MethodGet, resourceDiagnostics(http.HandlerFunc(e.handleNamespaces))))
	mux.Handle(companionAPI+"/kinds", e.authenticated(http.MethodGet, resourceDiagnostics(http.HandlerFunc(e.handleKinds))))
	mux.Handle(companionAPI+"/resources", e.authenticated(http.MethodGet, resourceDiagnostics(http.HandlerFunc(e.handleResources))))
	mux.Handle(companionAPI+"/resource", e.authenticated(http.MethodGet, resourceDiagnostics(http.HandlerFunc(e.handleResource))))
}

// routeClient handles the safe response at the HTTP boundary so no raw
// kubeconfig/client construction failure can be serialized.
func (e *serviceEpoch) routeClient(w http.ResponseWriter, r *http.Request, contextName string) (*k8s.CompanionClients, context.Context, func(), bool) {
	if e.registry.kubeClient == nil {
		writeAPIError(w, http.StatusServiceUnavailable, "cluster_unavailable", "cluster is unavailable", true)
		return nil, nil, nil, false
	}
	if err := validateContext(contextName); err != nil {
		writeAPIError(w, http.StatusBadRequest, "unsupported_context", "context is not available", false)
		return nil, nil, nil, false
	}
	ctx, cancel := e.registry.kubeClient.CompanionRequestContext(r.Context())
	clients, err := e.registry.kubeClient.NewCompanionClients(ctx, contextName)
	if err != nil {
		cancel()
		code, status := "cluster_unavailable", http.StatusServiceUnavailable
		if errors.Is(err, k8s.ErrCompanionContext) {
			code, status = "context_not_found", http.StatusNotFound
		}
		writeAPIError(w, status, code, safeMessage(code), status == http.StatusServiceUnavailable)
		return nil, nil, nil, false
	}
	return clients, ctx, cancel, true
}

func (e *serviceEpoch) handleContexts(w http.ResponseWriter, r *http.Request) {
	if !noQuery(w, r) {
		return
	}
	if e.registry.kubeClient == nil {
		writeAPIError(w, http.StatusServiceUnavailable, "cluster_unavailable", safeMessage("cluster_unavailable"), true)
		return
	}
	contexts, err := e.registry.kubeClient.ListContexts()
	if err != nil {
		writeAPIError(w, http.StatusServiceUnavailable, "cluster_unavailable", safeMessage("cluster_unavailable"), true)
		return
	}
	scope := sessionFromContext(r.Context())
	initial := scope.session.initialContext
	sort.Strings(contexts)
	data := make([]map[string]string, 0, len(contexts))
	for _, name := range contexts {
		if name != "" && !k8s.IsDebugClusterContext(name) {
			data = append(data, map[string]string{"name": name})
		}
	}
	writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": map[string]any{"contexts": data, "initialContext": initial}})
}

func (e *serviceEpoch) handleNamespaces(w http.ResponseWriter, r *http.Request) {
	contextName, ok := requiredQuery(w, r, "context")
	if !ok {
		return
	}
	if !onlyQuery(w, r, "context") {
		return
	}
	clients, ctx, cancel, ok := e.routeClient(w, r, contextName)
	if !ok {
		return
	}
	defer cancel()
	names, err := k8s.ListCompanionNamespaces(ctx, clients)
	if err != nil {
		writeClusterError(w, r.Context(), err)
		return
	}
	items := make([]map[string]string, 0, len(names))
	for _, name := range names {
		items = append(items, map[string]string{"name": name})
	}
	writeCollectionJSON(w, r, len(items), map[string]any{"namespaces": items})
}

func (e *serviceEpoch) handleKinds(w http.ResponseWriter, r *http.Request) {
	contextName, ok := requiredQuery(w, r, "context")
	if !ok {
		return
	}
	if !onlyQuery(w, r, "context") {
		return
	}
	clients, ctx, cancel, ok := e.routeClient(w, r, contextName)
	if !ok {
		return
	}
	defer cancel()
	kinds, warnings, err := k8s.DiscoverCompanionKinds(ctx, clients)
	if err != nil {
		writeClusterError(w, r.Context(), err)
		return
	}
	result := make([]ResourceKind, 0, len(kinds))
	for _, kind := range kinds {
		result = append(result, wireKind(kind))
	}
	messages := make([]string, 0, len(warnings))
	for _, warning := range warnings {
		messages = append(messages, warning.Message)
	}
	debug.LogK8s("Companion discovery result", map[string]interface{}{"context": contextName, "kindCount": len(result), "warnings": messages})
	writeCollectionJSON(w, r, len(result), map[string]any{"kinds": result, "warnings": messages})
}

func (e *serviceEpoch) handleResources(w http.ResponseWriter, r *http.Request) {
	query, ok := resourceQuery(w, r, false)
	if !ok {
		return
	}
	clients, ctx, cancel, ok := e.routeClient(w, r, query.context)
	if !ok {
		return
	}
	defer cancel()
	kind, err := companionKind(ctx, clients, query)
	if err != nil {
		writeClusterError(w, r.Context(), err)
		return
	}
	list, err := k8s.ListCompanionResources(ctx, clients, kind, query.namespace, query.continueToken)
	if err != nil {
		writeClusterError(w, r.Context(), err)
		return
	}
	items := make([]ResourceSummary, 0, len(list.Items))
	for i := range list.Items {
		items = append(items, summaryFor(&list.Items[i], query.context, kind))
	}
	data := map[string]any{"items": items}
	if list.GetContinue() != "" {
		data["continue"] = list.GetContinue()
	}
	writeCollectionJSON(w, r, len(items), data)
}

func (e *serviceEpoch) handleResource(w http.ResponseWriter, r *http.Request) {
	query, ok := resourceQuery(w, r, true)
	if !ok {
		return
	}
	clients, ctx, cancel, ok := e.routeClient(w, r, query.context)
	if !ok {
		return
	}
	defer cancel()
	kind, err := companionKind(ctx, clients, query)
	if err != nil {
		writeClusterError(w, r.Context(), err)
		return
	}
	object, err := k8s.GetCompanionResource(ctx, clients, kind, query.namespace, query.name)
	if err != nil {
		writeClusterError(w, r.Context(), err)
		return
	}
	if query.uid != "" && query.uid != string(object.GetUID()) {
		writeAPIError(w, http.StatusConflict, "stale_resource", "resource has changed", false)
		return
	}
	writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": detailFor(object, query.context, kind)})
}

type readQuery struct{ context, group, version, resource, namespace, name, uid, continueToken string }

func resourceQuery(w http.ResponseWriter, r *http.Request, detail bool) (readQuery, bool) {
	allowed := map[string]bool{"context": true, "group": true, "version": true, "resource": true, "namespace": true}
	if detail {
		allowed["name"], allowed["uid"] = true, true
	} else {
		allowed["continue"] = true
	}
	q := r.URL.Query()
	for key, values := range q {
		if !allowed[key] || len(values) != 1 {
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
			return readQuery{}, false
		}
	}
	get := func(name string, required bool, limit int) (string, bool) {
		values, present := q[name]
		if required && (!present || values[0] == "") {
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
			return "", false
		}
		value := q.Get(name)
		if len(value) > limit || (name != "continue" && invalidQueryTarget(name, value)) {
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
			return "", false
		}
		return value, true
	}
	contextName, ok := get("context", true, 1024)
	if !ok {
		return readQuery{}, false
	}
	group, ok := get("group", false, 512)
	if !ok {
		return readQuery{}, false
	}
	version, ok := get("version", true, 512)
	if !ok {
		return readQuery{}, false
	}
	resource, ok := get("resource", true, 512)
	if !ok {
		return readQuery{}, false
	}
	namespace, ok := get("namespace", false, 512)
	if !ok {
		return readQuery{}, false
	}
	query := readQuery{context: contextName, group: group, version: version, resource: resource, namespace: namespace}
	if detail {
		query.name, ok = get("name", true, 512)
		if !ok {
			return readQuery{}, false
		}
		query.uid, ok = get("uid", false, 512)
		if !ok {
			return readQuery{}, false
		}
	} else {
		query.continueToken, ok = get("continue", false, 16*1024)
		if !ok {
			return readQuery{}, false
		}
	}
	return query, true
}

func requiredQuery(w http.ResponseWriter, r *http.Request, key string) (string, bool) {
	values := r.URL.Query()[key]
	if len(values) != 1 || values[0] == "" || len(values[0]) > 1024 || invalidQueryTarget(key, values[0]) {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		return "", false
	}
	return values[0], true
}
func onlyQuery(w http.ResponseWriter, r *http.Request, allowed ...string) bool {
	permitted := map[string]bool{}
	for _, key := range allowed {
		permitted[key] = true
	}
	for key, values := range r.URL.Query() {
		if !permitted[key] || len(values) != 1 {
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
			return false
		}
	}
	return true
}
func noQuery(w http.ResponseWriter, r *http.Request) bool { return onlyQuery(w, r) }
func validateContext(value string) error {
	if value == "" || len(value) > 1024 || invalidContextName(value) || k8s.IsDebugClusterContext(value) {
		return errors.New("unsupported")
	}
	return nil
}

// Contexts are opaque kubeconfig map keys, not Kubernetes URL path segments.
func invalidContextName(value string) bool {
	for _, r := range value {
		if r < 32 || r == 127 {
			return true
		}
	}
	return !utf8.ValidString(value)
}
func invalidQueryTarget(key, value string) bool {
	if key == "context" {
		return invalidContextName(value)
	}
	return invalidTarget(value)
}
func invalidTarget(value string) bool {
	for _, r := range value {
		if r == '/' || r == '\\' || r < 32 || r == 127 {
			return true
		}
	}
	return !utf8.ValidString(value)
}

func companionKind(ctx context.Context, clients *k8s.CompanionClients, query readQuery) (k8s.CompanionKind, error) {
	kind, found, err := k8s.FindCompanionKind(ctx, clients, schema.GroupVersionResource{Group: query.group, Version: query.version, Resource: query.resource})
	if err != nil {
		return k8s.CompanionKind{}, err
	}
	if !found {
		return k8s.CompanionKind{}, errUnsupportedResource
	}
	if (!kind.Namespaced && query.namespace != "") || (kind.Namespaced && query.name != "" && query.namespace == "") {
		return k8s.CompanionKind{}, errInvalidResource
	}
	return kind, nil
}

var errUnsupportedResource = errors.New("unsupported resource")
var errInvalidResource = errors.New("invalid resource")

func wireKind(kind k8s.CompanionKind) ResourceKind {
	return ResourceKind{Group: kind.GVR.Group, Version: kind.GVR.Version, Resource: kind.GVR.Resource, Kind: kind.Kind, Label: kind.Label, Namespaced: kind.Namespaced}
}
func identityFor(obj *unstructured.Unstructured, contextName string, kind k8s.CompanionKind) ResourceIdentity {
	return ResourceIdentity{Context: contextName, Group: kind.GVR.Group, Version: kind.GVR.Version, Resource: kind.GVR.Resource, Namespace: obj.GetNamespace(), Name: obj.GetName(), UID: string(obj.GetUID()), ResourceVersion: obj.GetResourceVersion()}
}
func summaryFor(obj *unstructured.Unstructured, contextName string, kind k8s.CompanionKind) ResourceSummary {
	result := ResourceSummary{Identity: identityFor(obj, contextName, kind), Kind: wireKind(kind), CreatedAt: obj.GetCreationTimestamp().Time}
	if kind.GVR.Group == "" && kind.GVR.Resource == "pods" {
		phase, ready, restarts := podHealth(obj, nil)
		result.Status, result.Ready, result.Restarts = &phase, &ready, &restarts
	} else if status, found, _ := unstructured.NestedString(obj.Object, "status", "phase"); found {
		result.Status = &status
	} else if conditions, found, _ := unstructured.NestedSlice(obj.Object, "status", "conditions"); found {
		for _, raw := range conditions {
			condition, _ := raw.(map[string]any)
			if condition["type"] != "Ready" {
				continue
			}
			if status, ok := condition["status"].(string); ok {
				result.Status = &status
			}
			break
		}
	}
	return result
}
func detailFor(obj *unstructured.Unstructured, contextName string, kind k8s.CompanionKind) ResourceDetail {
	identity := identityFor(obj, contextName, kind)
	metadata := metadataFor(obj, kind.GVR.Group == "" && kind.GVR.Resource == "secrets")
	result := ResourceDetail{Identity: identity, Kind: wireKind(kind), Metadata: metadata}
	if kind.GVR.Group == "" && kind.GVR.Resource == "secrets" {
		return result
	}
	clean := sanitizedObject(obj.Object)
	result.Object = clean
	result.Spec, _, _ = unstructured.NestedFieldCopy(clean, "spec")
	result.Status, _, _ = unstructured.NestedFieldCopy(clean, "status")
	if kind.GVR.Group == "" && kind.GVR.Resource == "pods" {
		result.Pod = podView(obj)
	}
	return result
}
func metadataFor(obj *unstructured.Unstructured, secret bool) ResourceMetadata {
	result := ResourceMetadata{Name: obj.GetName(), Namespace: obj.GetNamespace(), UID: string(obj.GetUID()), ResourceVersion: obj.GetResourceVersion(), CreationTimestamp: obj.GetCreationTimestamp().Time, Labels: obj.GetLabels(), OwnerReferences: ownerReferences(obj.GetOwnerReferences()), Finalizers: obj.GetFinalizers()}
	if deletion := obj.GetDeletionTimestamp(); deletion != nil {
		value := deletion.Time
		result.DeletionTimestamp = &value
	}
	if !secret {
		annotations := cloneStrings(obj.GetAnnotations())
		delete(annotations, "kubectl.kubernetes.io/last-applied-configuration")
		result.Annotations = annotations
	}
	return result
}

func cloneStrings(in map[string]string) map[string]string {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]string, len(in))
	for key, value := range in {
		out[key] = value
	}
	return out
}
func ownerReferences(in []metav1.OwnerReference) []OwnerReference {
	out := make([]OwnerReference, 0, len(in))
	for _, owner := range in {
		out = append(out, OwnerReference{APIVersion: owner.APIVersion, Kind: owner.Kind, Name: owner.Name, UID: string(owner.UID), Controller: owner.Controller != nil && *owner.Controller})
	}
	return out
}
func sanitizedObject(input map[string]any) map[string]any {
	bytes, _ := json.Marshal(input)
	var out map[string]any
	_ = json.Unmarshal(bytes, &out)
	metadata, _ := out["metadata"].(map[string]any)
	delete(metadata, "managedFields")
	if annotations, ok := metadata["annotations"].(map[string]any); ok {
		delete(annotations, "kubectl.kubernetes.io/last-applied-configuration")
	}
	return out
}
func podView(obj *unstructured.Unstructured) *PodView {
	view := &PodView{Containers: []PodContainer{}}
	view.Phase, view.Ready, view.Restarts = podHealth(obj, &view.Containers)
	for _, owner := range ownerReferences(obj.GetOwnerReferences()) {
		if view.Owner == nil || owner.Controller {
			candidate := owner
			view.Owner = &candidate
			if owner.Controller {
				break
			}
		}
	}
	node, _, _ := unstructured.NestedString(obj.Object, "spec", "nodeName")
	view.Node = node
	return view
}

// List and detail use the same readiness rules. Read these fields in place so
// listing a pod never copies its env, mounts or nested container state.
func podHealth(obj *unstructured.Unstructured, details *[]PodContainer) (phase string, ready Readiness, restarts int) {
	phase, _, _ = unstructured.NestedString(obj.Object, "status", "phase")
	if obj.GetDeletionTimestamp() != nil {
		phase = "Terminating"
	}
	count := func(field, statusField string, init bool) {
		values, _, _ := unstructured.NestedFieldNoCopy(obj.Object, "spec", field)
		containers, _ := values.([]any)
		if len(containers) == 0 {
			return
		}
		statuses := containerStatusMap(obj, statusField)
		for _, raw := range containers {
			container, _ := raw.(map[string]any)
			name, _ := container["name"].(string)
			state := statuses[name]
			isReady, _ := state["ready"].(bool)
			restarted := integerValue(state["restartCount"])
			if !init {
				ready.Total++
				if isReady {
					ready.Ready++
				}
			}
			restarts += restarted
			if details != nil {
				image, _ := container["image"].(string)
				*details = append(*details, PodContainer{Name: name, Image: image, Init: init,
					Ready: isReady, Restarts: restarted, State: state["state"], LastState: state["lastState"]})
			}
		}
	}
	count("containers", "containerStatuses", false)
	count("initContainers", "initContainerStatuses", true)
	return phase, ready, restarts
}

func integerValue(value any) int {
	switch number := value.(type) {
	case int:
		return number
	case int32:
		return int(number)
	case int64:
		return int(number)
	case float64:
		return int(number)
	default:
		return 0
	}
}
func containerStatusMap(obj *unstructured.Unstructured, field string) map[string]map[string]any {
	raw, _, _ := unstructured.NestedFieldNoCopy(obj.Object, "status", field)
	values, _ := raw.([]any)
	result := map[string]map[string]any{}
	for _, value := range values {
		item, _ := value.(map[string]any)
		if name, _ := item["name"].(string); name != "" {
			result[name] = item
		}
	}
	return result
}
func writeClusterError(w http.ResponseWriter, ctx context.Context, err error) {
	if ctx.Err() != nil {
		return
	}
	if errors.Is(err, errUnsupportedResource) || errors.Is(err, errInvalidResource) {
		writeAPIError(w, http.StatusBadRequest, "unsupported_resource", "resource is not available", false)
		return
	}
	status, code := http.StatusServiceUnavailable, "cluster_unavailable"
	retryable := true
	if apierrors.IsForbidden(err) || apierrors.IsUnauthorized(err) {
		status, code, retryable = http.StatusForbidden, "cluster_forbidden", false
	} else if apierrors.IsNotFound(err) {
		status, code, retryable = http.StatusNotFound, "resource_not_found", false
	} else if apierrors.IsConflict(err) {
		status, code, retryable = http.StatusConflict, "pagination_expired", false
	} else if apierrors.IsTooManyRequests(err) {
		status, code = http.StatusTooManyRequests, "cluster_throttled"
	}
	writeAPIError(w, status, code, safeMessage(code), retryable)
}
func safeMessage(code string) string {
	switch code {
	case "context_not_found":
		return "context is not available"
	case "unsupported_resource":
		return "resource is not available"
	case "resource_not_found":
		return "resource was not found"
	case "cluster_forbidden":
		return "cluster access is denied"
	case "pagination_expired":
		return "resource list has changed"
	case "cluster_throttled":
		return "cluster is temporarily busy"
	default:
		return "cluster is unavailable"
	}
}

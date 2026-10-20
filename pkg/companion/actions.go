package companion

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"kubikles/pkg/k8s"
	"kubikles/pkg/resourceactions"
)

const restartAnnotation = "kubectl.kubernetes.io/restartedAt"

type actionPreviewInput struct {
	Identity       ResourceIdentity `json:"identity"`
	ActionID       string           `json:"actionId"`
	Mode           string           `json:"mode"`
	Replicas       *int32           `json:"replicas,omitempty"`
	SelectionToken string           `json:"selectionToken,omitempty"`
	TargetUID      string           `json:"targetUID,omitempty"`
}
type actionExecuteInput struct {
	PreviewToken string `json:"previewToken"`
	RequestID    string `json:"requestId"`
}

func (e *serviceEpoch) registerActionRoutes(mux *http.ServeMux) {
	// Unit route epochs predate on-call actions and are assembled directly.
	// Keep the store present whenever the routes are registered, while Enable
	// still constructs it before the listener is published in production.
	if e.onCall == nil {
		e.onCall = newActionStore(e.service.now, e.service.entropy)
		e.registry.onCall = e.onCall
	}
	mux.Handle(companionAPI+"/resource-actions", e.authenticated(http.MethodGet, resourceDiagnostics(http.HandlerFunc(e.handleActionCatalog))))
	mux.Handle(companionAPI+"/resource-actions/preview", e.authenticated(http.MethodPost, resourceDiagnostics(http.HandlerFunc(e.handleActionPreview))))
	mux.Handle(companionAPI+"/resource-actions/execute", e.authenticated(http.MethodPost, resourceDiagnostics(http.HandlerFunc(e.handleActionExecute))))
	mux.Handle(companionAPI+"/resource-actions/result", e.authenticated(http.MethodGet, resourceDiagnostics(http.HandlerFunc(e.handleActionResult))))
}

func actionIdentityValid(identity ResourceIdentity) bool {
	if identity.Context == "" || identity.Version == "" || identity.Resource == "" || identity.Name == "" || identity.UID == "" || identity.ResourceVersion == "" || validateContext(identity.Context) != nil {
		return false
	}
	for key, value := range map[string]string{"group": identity.Group, "version": identity.Version, "resource": identity.Resource, "namespace": identity.Namespace, "name": identity.Name, "uid": identity.UID, "resourceVersion": identity.ResourceVersion} {
		if len(value) > 512 || invalidQueryTarget(key, value) {
			return false
		}
	}
	return true
}
func identityQuery(identity ResourceIdentity) readQuery {
	return readQuery{context: identity.Context, group: identity.Group, version: identity.Version, resource: identity.Resource, namespace: identity.Namespace, name: identity.Name, uid: identity.UID}
}

func (e *serviceEpoch) handleActionCatalog(w http.ResponseWriter, r *http.Request) {
	query, ok := resourceQuery(w, r, true)
	if !ok {
		return
	}
	if query.uid == "" {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		return
	}
	clients, ctx, cancel, ok := e.routeClient(w, r, query.context)
	if !ok {
		return
	}
	defer cancel()
	kind, source, identity, ok := actionSource(w, ctx, clients, query)
	if !ok {
		return
	}
	writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": ActionCatalog{Identity: identity, Actions: catalogFor(kind, source)}})
}
func actionSource(w http.ResponseWriter, ctx context.Context, clients *k8s.CompanionClients, query readQuery) (k8s.CompanionKind, *unstructured.Unstructured, ResourceIdentity, bool) {
	kind, err := companionKind(ctx, clients, query)
	if err != nil {
		writeClusterError(w, ctx, err)
		return k8s.CompanionKind{}, nil, ResourceIdentity{}, false
	}
	source, err := k8s.GetCompanionResource(ctx, clients, kind, query.namespace, query.name)
	if err != nil {
		writeClusterError(w, ctx, err)
		return k8s.CompanionKind{}, nil, ResourceIdentity{}, false
	}
	identity := identityFor(source, query.context, kind)
	if query.uid == "" || query.uid != identity.UID {
		writeAPIError(w, http.StatusConflict, "stale_resource", "resource has changed", false)
		return k8s.CompanionKind{}, nil, ResourceIdentity{}, false
	}
	return kind, source, identity, true
}

func catalogFor(kind k8s.CompanionKind, source *unstructured.Unstructured) []ActionOption {
	if source.GetDeletionTimestamp() != nil {
		return []ActionOption{}
	}
	options := builtinActions(kind, source)
	for _, action := range k8s.ResourceActions(kind.GVR.Group, kind.GVR.Resource) {
		modes := []ActionMode{}
		for _, mode := range action.Modes {
			if mode.ID != "all" && mode.ID != "cluster" {
				modes = append(modes, ActionMode{ID: mode.ID, Label: mode.Label, SelectTarget: mode.SelectTargets})
			}
		}
		if len(modes) > 0 {
			options = append(options, ActionOption{ID: action.ID, Label: action.Label, Description: action.Description, Modes: modes})
		}
	}
	return options
}
func builtinActions(kind k8s.CompanionKind, source *unstructured.Unstructured) []ActionOption {
	mode := []ActionMode{{ID: "single", Label: "This resource"}}
	group, resource := kind.GVR.Group, kind.GVR.Resource
	if group == "apps" && (resource == "deployments" || resource == "statefulsets" || resource == "daemonsets") {
		result := []ActionOption{{ID: "workload.restart", Label: "Restart", Description: "Request a rollout by updating the workload template.", Modes: mode}}
		if resource != "daemonsets" {
			current := replicasFor(source)
			result = append(result, ActionOption{ID: "workload.scale", Label: "Scale", Description: "Set the desired replica count.", Modes: mode, RequiresReplicas: true, CurrentReplicas: &current})
		}
		return result
	}
	if group == "batch" && resource == "cronjobs" {
		suspended, _, _ := unstructured.NestedBool(source.Object, "spec", "suspend")
		if suspended {
			return []ActionOption{{ID: "cronjob.resume", Label: "Resume", Description: "Resume CronJob scheduling.", Modes: mode}, {ID: "cronjob.run", Label: "Run now", Description: "Create one Job from this CronJob template.", Modes: mode}}
		}
		return []ActionOption{{ID: "cronjob.suspend", Label: "Suspend", Description: "Suspend future CronJob schedules.", Modes: mode}, {ID: "cronjob.run", Label: "Run now", Description: "Create one Job from this CronJob template.", Modes: mode}}
	}
	return []ActionOption{}
}
func replicasFor(obj *unstructured.Unstructured) int32 {
	value, found, _ := unstructured.NestedInt64(obj.Object, "spec", "replicas")
	if !found {
		return 1
	}
	return int32(value)
}
func findOption(options []ActionOption, id, mode string) (ActionOption, bool) {
	for _, option := range options {
		if option.ID == id {
			for _, candidate := range option.Modes {
				if candidate.ID == mode {
					return option, true
				}
			}
		}
	}
	return ActionOption{}, false
}

func (e *serviceEpoch) handleActionPreview(w http.ResponseWriter, r *http.Request) {
	var input actionPreviewInput
	if !decodeJSON(w, r, &input) {
		return
	}
	if !actionIdentityValid(input.Identity) || input.ActionID == "" || input.Mode == "" || len(input.ActionID) > 256 || len(input.Mode) > 128 || (input.ActionID != "workload.scale" && input.Replicas != nil) || ((input.SelectionToken == "") != (input.TargetUID == "")) {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "action request is invalid", false)
		return
	}
	clients, ctx, cancel, ok := e.routeClient(w, r, input.Identity.Context)
	if !ok {
		return
	}
	defer cancel()
	kind, source, identity, ok := actionSource(w, ctx, clients, identityQuery(input.Identity))
	if !ok {
		return
	}
	if identity.ResourceVersion != input.Identity.ResourceVersion || source.GetDeletionTimestamp() != nil {
		writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": deniedPreview(input, "The resource changed; refresh before acting.")})
		return
	}
	option, found := findOption(catalogFor(kind, source), input.ActionID, input.Mode)
	if !found {
		writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": deniedPreview(input, "This action is not available for the resource.")})
		return
	}
	if option.RequiresReplicas && (input.Replicas == nil || *input.Replicas < 0) {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "replica count is invalid", false)
		return
	}
	if input.ActionID == "workload.scale" || strings.HasPrefix(input.ActionID, "workload.") || strings.HasPrefix(input.ActionID, "cronjob.") {
		plan, err := builtinActionPlan(input, identity, source, option)
		if err != nil {
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "action request is invalid", false)
			return
		}
		stored, err := e.onCall.create(sessionFromContext(r.Context()).ID(), plan)
		if err != nil {
			writeActionStoreError(w, err)
			return
		}
		writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": stored})
		return
	}
	ref := resourceactions.ResourceRef{Context: identity.Context, Group: identity.Group, Version: identity.Version, Resource: identity.Resource, Namespace: identity.Namespace, Name: identity.Name, UID: identity.UID}
	if input.SelectionToken != "" {
		plan, err := e.onCall.selectTarget(sessionFromContext(r.Context()).ID(), input.SelectionToken, input.TargetUID, identity, input.ActionID, input.Mode)
		if err != nil {
			writeActionStoreError(w, err)
			return
		}
		stored, err := e.onCall.create(sessionFromContext(r.Context()).ID(), plan)
		if err != nil {
			writeActionStoreError(w, err)
			return
		}
		writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": stored})
		return
	}
	providerPlan, err := k8s.PrepareCompanionResourceAction(ctx, clients, ref, input.ActionID, input.Mode)
	if err != nil {
		writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": deniedPreview(input, "The action cannot be prepared for the current resource.")})
		return
	}
	if len(providerPlan.Targets) == 0 || len(providerPlan.Targets) > 100 {
		writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": deniedPreview(input, "Too many affected resources; narrow the selection.")})
		return
	}
	selectedMode := false
	for _, mode := range option.Modes {
		if mode.ID == input.Mode {
			selectedMode = mode.SelectTarget
			break
		}
	}
	if selectedMode {
		preview, err := e.onCall.createSelection(sessionFromContext(r.Context()).ID(), identity, input.ActionID, input.Mode, option.Label, providerPlan.Summary, providerPlan)
		if err != nil {
			writeActionStoreError(w, err)
			return
		}
		writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": preview})
		return
	}
	if len(providerPlan.Targets) != 1 {
		writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": deniedPreview(input, "This action affects more than one resource and is unavailable.")})
		return
	}
	plan := actionPlan{kind: "provider", identity: identity, actionID: input.ActionID, mode: input.Mode, label: option.Label, summary: providerPlan.Summary, target: actionTargetFromProvider(providerPlan.Targets[0]), provider: providerPlan}
	stored, err := e.onCall.create(sessionFromContext(r.Context()).ID(), plan)
	if err != nil {
		writeActionStoreError(w, err)
		return
	}
	writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": stored})
}
func deniedPreview(input actionPreviewInput, reason string) ActionPreview {
	return ActionPreview{Identity: input.Identity, ActionID: input.ActionID, Mode: input.Mode, Allowed: false, Reason: reason, Targets: []ActionTarget{}}
}
func builtinActionPlan(input actionPreviewInput, identity ResourceIdentity, source *unstructured.Unstructured, option ActionOption) (actionPlan, error) {
	plan := actionPlan{kind: "builtin", identity: identity, actionID: input.ActionID, mode: input.Mode, label: option.Label, target: ActionTarget{Identity: identity, Kind: source.GetKind()}}
	switch input.ActionID {
	case "workload.restart":
		plan.summary = "Update the workload template to request a rollout."
	case "workload.scale":
		if input.Replicas == nil {
			return actionPlan{}, errInvalidAction
		}
		current := replicasFor(source)
		requested := *input.Replicas
		plan.summary = fmt.Sprintf("Scale from %d to %d replicas.", current, requested)
		plan.currentReplicas, plan.requestedReplicas = &current, &requested
	case "cronjob.suspend":
		plan.summary = "Suspend future CronJob schedules."
	case "cronjob.resume":
		plan.summary = "Resume CronJob scheduling."
	case "cronjob.run":
		plan.summary = "Create one Job from the current CronJob template."
	default:
		return actionPlan{}, errInvalidAction
	}
	return plan, nil
}

func (e *serviceEpoch) handleActionExecute(w http.ResponseWriter, r *http.Request) {
	var input actionExecuteInput
	if !decodeJSON(w, r, &input) {
		return
	}
	parsed, err := uuid.Parse(input.RequestID)
	if err != nil || parsed.String() != input.RequestID || input.PreviewToken == "" {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "action request is invalid", false)
		return
	}
	preview, record, replay, err := e.onCall.reserve(sessionFromContext(r.Context()).ID(), input.PreviewToken, input.RequestID)
	if err != nil {
		if errors.Is(err, errActionInProgress) {
			pending := ActionOutcome{RequestID: input.RequestID, Outcome: "pending", Message: "Request is in progress; acceptance is not yet confirmed.", CheckedAt: e.service.now().UTC().Format(time.RFC3339)}
			writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": pending})
			return
		}
		writeActionStoreError(w, err)
		return
	}
	if replay != nil {
		writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": *replay})
		return
	}
	outcome := e.dispatchAction(r.Context(), preview.plan, input.RequestID)
	e.onCall.complete(record, outcome)
	writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": outcome})
}
func (e *serviceEpoch) handleActionResult(w http.ResponseWriter, r *http.Request) {
	requestID, ok := requiredQuery(w, r, "requestId")
	if !ok || !onlyQuery(w, r, "requestId") {
		return
	}
	if parsed, err := uuid.Parse(requestID); err != nil || parsed.String() != requestID {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		return
	}
	outcome, found := e.onCall.result(sessionFromContext(r.Context()).ID(), requestID)
	if !found {
		writeAPIError(w, http.StatusNotFound, "action_not_found", "action result is unavailable", false)
		return
	}
	writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": outcome})
}
func (e *serviceEpoch) dispatchAction(ctx context.Context, plan actionPlan, requestID string) ActionOutcome {
	now := e.service.now().UTC().Format(time.RFC3339)
	outcome := ActionOutcome{RequestID: requestID, Outcome: "failed", Identity: plan.identity, Target: plan.target, ActionID: plan.actionID, Label: plan.label, Message: "The action was not accepted.", CheckedAt: now}
	clients, request, cancel, ok := e.routeClientResult(ctx, plan.identity.Context)
	if !ok {
		outcome.Outcome, outcome.Message, outcome.ErrorCode = "unknown", "Action outcome is unknown; refresh the resource before retrying.", "cluster_unavailable"
		return outcome
	}
	defer cancel()
	if err := request.Err(); err != nil {
		outcome.Outcome, outcome.Message, outcome.ErrorCode = "unknown", "Action outcome is unknown; refresh the resource before retrying.", "cluster_unavailable"
		return outcome
	}
	source, err := clients.Dynamic.Resource(schema.GroupVersionResource{Group: plan.identity.Group, Version: plan.identity.Version, Resource: plan.identity.Resource}).Namespace(plan.identity.Namespace).Get(request, plan.identity.Name, metav1.GetOptions{})
	if err != nil {
		return dispatchBuiltinError(outcome, err)
	}
	if string(source.GetUID()) != plan.identity.UID || source.GetResourceVersion() != plan.identity.ResourceVersion || source.GetDeletionTimestamp() != nil {
		outcome.ErrorCode, outcome.Message = "stale_resource", "The resource changed before the action was sent."
		return outcome
	}
	if plan.kind == "provider" {
		provider := plan.provider
		provider.RequestID = requestID
		results, err := k8s.ExecuteCompanionResourceAction(request, clients, provider, plan.identity.ResourceVersion)
		if err != nil {
			return dispatchProviderError(outcome, err)
		}
		if len(results) != 1 {
			outcome.Outcome, outcome.Message, outcome.ErrorCode = "unknown", "Action outcome is unknown; refresh the resource before retrying.", "provider_outcome_unknown"
			return outcome
		}
		if results[0].Result.Status == "requested" {
			outcome.Outcome, outcome.Message = "accepted", "The action was accepted by Kubernetes."
			outcome.Generation = results[0].Generation
		} else if results[0].Result.Status == "pending" {
			outcome.Outcome, outcome.Message = "pending", "The action is already pending reconciliation."
		} else {
			outcome.Outcome, outcome.Message, outcome.ErrorCode = "unknown", "Action outcome is unknown; refresh the resource before retrying.", "provider_outcome_unknown"
		}
		return outcome
	}
	mutated, err := executeBuiltin(request, clients, plan, source, requestID)
	if err != nil {
		return dispatchBuiltinError(outcome, err)
	}
	outcome.Outcome, outcome.Message = "accepted", "The action was accepted by Kubernetes."
	if generation := mutated.GetGeneration(); generation > 0 {
		outcome.Generation = &generation
	}
	return outcome
}
func dispatchBuiltinError(outcome ActionOutcome, err error) ActionOutcome {
	switch {
	case apierrors.IsForbidden(err):
		outcome.ErrorCode, outcome.Message = "cluster_forbidden", "Cluster permissions do not allow this action"
	case apierrors.IsConflict(err) || apierrors.IsNotFound(err):
		outcome.ErrorCode, outcome.Message = "stale_resource", "The resource changed before the action was sent."
	case apierrors.IsInvalid(err) || apierrors.IsBadRequest(err):
		outcome.ErrorCode, outcome.Message = "action_rejected", "The cluster rejected this action."
	default:
		outcome.Outcome, outcome.ErrorCode, outcome.Message = "unknown", "cluster_unavailable", "Action outcome is unknown; refresh the resource before retrying."
	}
	return outcome
}
func dispatchProviderError(outcome ActionOutcome, err error) ActionOutcome {
	if errors.Is(err, resourceactions.ErrSourceChanged) || apierrors.IsConflict(err) || apierrors.IsNotFound(err) {
		outcome.ErrorCode, outcome.Message = "stale_resource", "The resource changed before the action was sent."
	} else if apierrors.IsForbidden(err) {
		outcome.ErrorCode, outcome.Message = "cluster_forbidden", "Cluster permissions do not allow this action"
	} else {
		outcome.Outcome, outcome.ErrorCode, outcome.Message = "unknown", "provider_outcome_unknown", "Action outcome is unknown; refresh the resource before retrying."
	}
	return outcome
}
func executeBuiltin(ctx context.Context, clients *k8s.CompanionClients, plan actionPlan, source *unstructured.Unstructured, requestID string) (*unstructured.Unstructured, error) {
	resource := clients.Dynamic.Resource(schema.GroupVersionResource{Group: plan.identity.Group, Version: plan.identity.Version, Resource: plan.identity.Resource}).Namespace(plan.identity.Namespace)
	if plan.actionID == "cronjob.run" {
		job, err := manualJob(source, requestID)
		if err != nil {
			return nil, err
		}
		jobs := clients.Dynamic.Resource(schema.GroupVersionResource{Group: "batch", Version: "v1", Resource: "jobs"}).Namespace(plan.identity.Namespace)
		created, err := jobs.Create(ctx, job, metav1.CreateOptions{})
		if apierrors.IsAlreadyExists(err) {
			existing, getErr := jobs.Get(ctx, job.GetName(), metav1.GetOptions{})
			if getErr == nil && existing.GetAnnotations()["kubikles.io/action-request"] == requestID && existing.GetAnnotations()["kubikles.io/action-source-uid"] == plan.identity.UID {
				return existing, nil
			}
		}
		return created, err
	}
	operations := []map[string]any{{"op": "test", "path": "/metadata/uid", "value": plan.identity.UID}, {"op": "test", "path": "/metadata/resourceVersion", "value": plan.identity.ResourceVersion}}
	switch plan.actionID {
	case "workload.restart":
		if _, found, _ := unstructured.NestedMap(source.Object, "spec", "template", "metadata"); !found {
			operations = append(operations, map[string]any{"op": "add", "path": "/spec/template/metadata", "value": map[string]any{}})
		}
		if _, found, _ := unstructured.NestedMap(source.Object, "spec", "template", "metadata", "annotations"); !found {
			operations = append(operations, map[string]any{"op": "add", "path": "/spec/template/metadata/annotations", "value": map[string]string{}})
		}
		operations = append(operations, map[string]any{"op": "add", "path": "/spec/template/metadata/annotations/kubectl.kubernetes.io~1restartedAt", "value": time.Now().UTC().Format(time.RFC3339)})
	case "workload.scale":
		operations = append(operations, map[string]any{"op": "add", "path": "/spec/replicas", "value": *plan.requestedReplicas})
	case "cronjob.suspend":
		operations = append(operations, map[string]any{"op": "add", "path": "/spec/suspend", "value": true})
	case "cronjob.resume":
		operations = append(operations, map[string]any{"op": "add", "path": "/spec/suspend", "value": false})
	default:
		return nil, errInvalidAction
	}
	body, err := json.Marshal(operations)
	if err != nil {
		return nil, err
	}
	return resource.Patch(ctx, plan.identity.Name, types.JSONPatchType, body, metav1.PatchOptions{})
}
func manualJob(source *unstructured.Unstructured, requestID string) (*unstructured.Unstructured, error) {
	template, found, err := unstructured.NestedMap(source.Object, "spec", "jobTemplate", "spec")
	if err != nil || !found {
		return nil, errInvalidAction
	}
	copyTemplate := runtimeDeepCopy(template)
	metadata, found, _ := unstructured.NestedMap(copyTemplate, "template", "metadata")
	if !found {
		metadata = map[string]any{}
		_ = unstructured.SetNestedMap(copyTemplate, metadata, "template", "metadata")
	}
	annotations, _, _ := unstructured.NestedStringMap(metadata, "annotations")
	if annotations == nil {
		annotations = map[string]string{}
	}
	annotations["kubikles.io/action-request"] = requestID
	annotations["kubikles.io/action-source-uid"] = string(source.GetUID())
	_ = unstructured.SetNestedStringMap(copyTemplate, annotations, "template", "metadata", "annotations")
	name := source.GetName() + "-manual-" + strings.ReplaceAll(requestID[:8], "-", "")
	job := &unstructured.Unstructured{Object: map[string]any{"apiVersion": batchv1.SchemeGroupVersion.String(), "kind": "Job", "metadata": map[string]any{"name": name, "namespace": source.GetNamespace()}, "spec": copyTemplate}}
	job.SetAnnotations(map[string]string{"kubikles.io/action-request": requestID, "kubikles.io/action-source-uid": string(source.GetUID())})
	return job, nil
}
func runtimeDeepCopy(value map[string]any) map[string]any {
	bytes, _ := json.Marshal(value)
	var copy map[string]any
	_ = json.Unmarshal(bytes, &copy)
	return copy
}

func (e *serviceEpoch) handleResourceEvents(w http.ResponseWriter, r *http.Request) {
	query, ok := resourceQuery(w, r, true)
	if !ok || query.uid == "" {
		if ok {
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		}
		return
	}
	clients, ctx, cancel, ok := e.routeClient(w, r, query.context)
	if !ok {
		return
	}
	defer cancel()
	_, _, identity, ok := actionSource(w, ctx, clients, query)
	if !ok {
		return
	}
	list, err := clients.Typed.CoreV1().Events(query.namespace).List(ctx, metav1.ListOptions{FieldSelector: "involvedObject.uid=" + query.uid, Limit: 21})
	if err != nil {
		if apierrors.IsForbidden(err) {
			writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": ResourceEvents{Identity: identity, CheckedAt: e.service.now().UTC().Format(time.RFC3339), Events: []ResourceEvent{}}})
			return
		}
		writeClusterError(w, r.Context(), err)
		return
	}
	items := make([]corev1.Event, 0, len(list.Items))
	for _, event := range list.Items {
		if string(event.InvolvedObject.UID) == query.uid {
			items = append(items, event)
		}
	}
	sort.Slice(items, func(i, j int) bool { return eventTime(items[i]).After(eventTime(items[j])) })
	truncated := len(items) > 20
	if len(items) > 20 {
		items = items[:20]
	}
	events := make([]ResourceEvent, 0, len(items))
	for _, event := range items {
		message := event.Message
		if len(message) > 2048 {
			message = message[:2048]
			truncated = true
		}
		events = append(events, ResourceEvent{Type: event.Type, Reason: event.Reason, Message: message, Count: event.Count, LastTimestamp: eventTime(event).UTC().Format(time.RFC3339)})
	}
	writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": ResourceEvents{Identity: identity, CheckedAt: e.service.now().UTC().Format(time.RFC3339), Events: events, Truncated: truncated}})
}
func eventTime(event corev1.Event) time.Time {
	if !event.LastTimestamp.IsZero() {
		return event.LastTimestamp.Time
	}
	if !event.EventTime.IsZero() {
		return event.EventTime.Time
	}
	return event.CreationTimestamp.Time
}
func writeActionStoreError(w http.ResponseWriter, err error) {
	switch err {
	case errRequestConflict:
		writeAPIError(w, http.StatusConflict, "request_id_conflict", "request id belongs to another action", false)
	case errPreviewConsumed:
		writeAPIError(w, http.StatusConflict, "preview_consumed", "confirmation has already been used", false)
	case errActionLimit:
		writeAPIError(w, http.StatusTooManyRequests, "action_limit", "too many actions are in progress", false)
	default:
		writeAPIError(w, http.StatusConflict, "preview_unavailable", "confirmation is unavailable", false)
	}
}

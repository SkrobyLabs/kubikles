package companion

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"
	corev1 "k8s.io/api/core/v1"
	policyv1 "k8s.io/api/policy/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	validation "k8s.io/apimachinery/pkg/util/validation"

	"kubikles/pkg/k8s"
)

type evictionQuery struct{ context, namespace, name, uid string }
type evictionSubmission struct {
	PreviewToken string `json:"previewToken"`
	RequestID    string `json:"requestId"`
}

func (e *serviceEpoch) registerEvictionRoutes(mux *http.ServeMux) {
	mux.Handle(companionAPI+"/pods/eviction-preview", e.authenticated(http.MethodGet, http.HandlerFunc(e.handleEvictionPreview)))
	mux.Handle(companionAPI+"/pods/evictions", e.authenticated(http.MethodPost, http.HandlerFunc(e.handleEviction)))
}

func evictionTargetQuery(w http.ResponseWriter, r *http.Request) (evictionQuery, bool) {
	q := r.URL.Query()
	if len(q) != 4 {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		return evictionQuery{}, false
	}
	get := func(name string, limit int) (string, bool) {
		values, ok := q[name]
		if !ok || len(values) != 1 || values[0] == "" || len(values[0]) > limit || invalidQueryTarget(name, values[0]) {
			return "", false
		}
		return values[0], true
	}
	contextName, ok := get("context", 1024)
	if !ok || validateContext(contextName) != nil {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		return evictionQuery{}, false
	}
	namespace, ok := get("namespace", 253)
	if !ok || len(validation.IsDNS1123Label(namespace)) != 0 {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		return evictionQuery{}, false
	}
	name, ok := get("name", 253)
	if !ok || len(validation.IsDNS1123Subdomain(name)) != 0 {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		return evictionQuery{}, false
	}
	uid, ok := get("uid", 512)
	if !ok {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		return evictionQuery{}, false
	}
	return evictionQuery{context: contextName, namespace: namespace, name: name, uid: uid}, true
}

func (e *serviceEpoch) handleEvictionPreview(w http.ResponseWriter, r *http.Request) {
	query, ok := evictionTargetQuery(w, r)
	if !ok {
		return
	}
	clients, ctx, cancel, ok := e.routeClient(w, r, query.context)
	if !ok {
		return
	}
	defer cancel()
	pod, err := clients.Typed.CoreV1().Pods(query.namespace).Get(ctx, query.name, metav1.GetOptions{})
	if err != nil {
		writeEvictionPreflightError(w, r.Context(), err)
		return
	}
	if string(pod.UID) != query.uid {
		writeAPIError(w, http.StatusConflict, "stale_resource", "resource has changed", false)
		return
	}
	preview, direct, err := classifyEviction(ctx, clients, pod, query.context)
	if err != nil {
		writeEvictionPreflightError(w, r.Context(), err)
		return
	}
	if !preview.Allowed {
		writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": preview})
		return
	}
	preview, err = e.actions.create(sessionFromContext(r.Context()).ID(), preview, direct)
	if err != nil {
		writeAPIError(w, http.StatusTooManyRequests, "action_limit", "too many pending actions", false)
		return
	}
	writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": preview})
}

func classifyEviction(ctx context.Context, clients *k8s.CompanionClients, pod *corev1.Pod, contextName string) (EvictionPreview, *EvictionOwner, error) {
	identity := ResourceIdentity{Context: contextName, Group: "", Version: "v1", Resource: "pods", Namespace: pod.Namespace, Name: pod.Name, UID: string(pod.UID), ResourceVersion: pod.ResourceVersion}
	preview := EvictionPreview{Identity: identity, Category: "killable", Action: "Kill", Allowed: true}
	deny := func(reason string) (EvictionPreview, *EvictionOwner, error) {
		preview.Allowed = false
		preview.Reason = reason
		return preview, nil, nil
	}
	if pod.DeletionTimestamp != nil {
		return deny("Terminating pods cannot be evicted.")
	}
	if pod.Status.Phase == corev1.PodSucceeded || pod.Status.Phase == corev1.PodFailed {
		return deny("Completed pods cannot be evicted.")
	}
	if _, mirror := pod.Annotations[corev1.MirrorPodAnnotationKey]; mirror {
		return deny("Mirror pods cannot be evicted.")
	}
	var direct *EvictionOwner
	for _, owner := range pod.OwnerReferences {
		if owner.Controller != nil && *owner.Controller {
			direct = &EvictionOwner{Kind: owner.Kind, Name: owner.Name, UID: string(owner.UID)}
			break
		}
	}
	if direct == nil {
		return preview, nil, nil
	}
	preview.Owner = cloneEvictionOwner(direct)
	switch direct.Kind {
	case "DaemonSet", "Node":
		preview.Category, preview.Action, preview.Allowed, preview.Reason = "daemon", "Evict", false, "Daemon-managed pods cannot be evicted."
		return preview, direct, nil
	case "ReplicaSet", "StatefulSet":
		preview.Category, preview.Action = "reschedulable", "Evict"
	case "Job":
		preview.Category, preview.Action = "killable", "Kill"
	}
	if direct.Kind != "ReplicaSet" && direct.Kind != "Job" {
		return preview, direct, nil
	}
	resolved, err := resolveEvictionOwner(ctx, clients, pod.Namespace, direct)
	if err != nil {
		if ctx.Err() != nil {
			return EvictionPreview{}, nil, ctx.Err()
		}
		return preview, direct, nil
	}
	preview.Owner = resolved
	return preview, direct, nil
}

func resolveEvictionOwner(ctx context.Context, clients *k8s.CompanionClients, namespace string, direct *EvictionOwner) (*EvictionOwner, error) {
	var owners []metav1.OwnerReference
	var uid types.UID
	switch direct.Kind {
	case "ReplicaSet":
		object, err := clients.Typed.AppsV1().ReplicaSets(namespace).Get(ctx, direct.Name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		uid, owners = object.UID, object.OwnerReferences
	case "Job":
		object, err := clients.Typed.BatchV1().Jobs(namespace).Get(ctx, direct.Name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		uid, owners = object.UID, object.OwnerReferences
	default:
		return cloneEvictionOwner(direct), nil
	}
	if string(uid) != direct.UID {
		return nil, errors.New("owner changed")
	}
	for _, owner := range owners {
		if owner.Controller != nil && *owner.Controller {
			return &EvictionOwner{Kind: owner.Kind, Name: owner.Name, UID: string(owner.UID)}, nil
		}
	}
	return cloneEvictionOwner(direct), nil
}

func (e *serviceEpoch) handleEviction(w http.ResponseWriter, r *http.Request) {
	var input evictionSubmission
	if !decodeJSON(w, r, &input) {
		return
	}
	if input.PreviewToken == "" || len(input.PreviewToken) > 128 || input.RequestID == "" || uuid.Validate(input.RequestID) != nil || uuid.MustParse(input.RequestID).String() != input.RequestID {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request JSON is invalid", false)
		return
	}
	preview, record, replay, err := e.actions.reserve(sessionFromContext(r.Context()).ID(), input.PreviewToken, input.RequestID)
	if replay != nil {
		if replay.retryAfter > 0 {
			w.Header().Set("Retry-After", strconv.Itoa(replay.retryAfter))
		}
		writeJSON(w, r.Context(), replay.status, replay.body)
		return
	}
	if err != nil {
		writeEvictionStoreError(w, err)
		return
	}
	result := e.performEviction(r.Context(), preview)
	e.actions.complete(record, result)
	if result.retryAfter > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(result.retryAfter))
	}
	writeJSON(w, r.Context(), result.status, result.body)
}

func (e *serviceEpoch) performEviction(request context.Context, preview *storedEvictionPreview) evictionResult {
	if request.Err() != nil {
		return evictionError(http.StatusServiceUnavailable, "cluster_unavailable", "cluster is unavailable")
	}
	clients, ctx, cancel, ok := e.routeClientResult(request, preview.preview.Identity.Context)
	if !ok {
		return evictionError(http.StatusServiceUnavailable, "cluster_unavailable", "cluster is unavailable")
	}
	defer cancel()
	ctx, deadline := context.WithTimeout(ctx, 30*time.Second)
	defer deadline()
	pod, err := clients.Typed.CoreV1().Pods(preview.preview.Identity.Namespace).Get(ctx, preview.preview.Identity.Name, metav1.GetOptions{})
	if err != nil {
		return preflightEvictionResult(err)
	}
	if string(pod.UID) != preview.preview.Identity.UID || pod.ResourceVersion != preview.preview.Identity.ResourceVersion {
		return evictionError(http.StatusConflict, "stale_resource", "resource has changed")
	}
	current, direct, err := classifyEviction(ctx, clients, pod, preview.preview.Identity.Context)
	if err != nil {
		return preflightEvictionResult(err)
	}
	if !current.Allowed || current.Category != preview.preview.Category || current.Action != preview.preview.Action || !sameOwner(current.Owner, preview.preview.Owner) || !sameOwner(direct, preview.direct) {
		return evictionError(http.StatusConflict, "stale_resource", "resource has changed")
	}
	if request.Err() != nil || ctx.Err() != nil {
		return evictionError(http.StatusServiceUnavailable, "cluster_unavailable", "cluster is unavailable")
	}
	uid, rv := types.UID(preview.preview.Identity.UID), preview.preview.Identity.ResourceVersion
	eviction := &policyv1.Eviction{TypeMeta: metav1.TypeMeta{APIVersion: "policy/v1", Kind: "Eviction"}, ObjectMeta: metav1.ObjectMeta{Name: preview.preview.Identity.Name, Namespace: preview.preview.Identity.Namespace}, DeleteOptions: &metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &rv}}}
	err = clients.Typed.CoreV1().RESTClient().Post().Namespace(preview.preview.Identity.Namespace).Resource("pods").Name(preview.preview.Identity.Name).SubResource("eviction").Body(eviction).MaxRetries(0).Do(ctx).Error()
	if err == nil {
		return evictionResult{status: http.StatusOK, body: map[string]any{"data": EvictionOutcome{Outcome: "accepted", Identity: preview.preview.Identity}}}
	}
	return dispatchEvictionResult(err)
}

func (e *serviceEpoch) routeClientResult(ctx context.Context, contextName string) (*k8s.CompanionClients, context.Context, func(), bool) {
	if e.registry.kubeClient == nil || validateContext(contextName) != nil {
		return nil, nil, nil, false
	}
	request, cancel := e.registry.kubeClient.CompanionRequestContext(ctx)
	clients, err := e.registry.kubeClient.NewCompanionClients(request, contextName)
	if err != nil {
		cancel()
		return nil, nil, nil, false
	}
	return clients, request, cancel, true
}
func sameOwner(a, b *EvictionOwner) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.Kind == b.Kind && a.Name == b.Name && a.UID == b.UID
}
func writeEvictionStoreError(w http.ResponseWriter, err error) {
	switch err {
	case errRequestConflict:
		writeAPIError(w, http.StatusConflict, "request_id_conflict", "request id belongs to another action", false)
	case errActionInProgress:
		writeAPIError(w, http.StatusConflict, "action_in_progress", "action is already in progress", false)
	case errPreviewConsumed:
		writeAPIError(w, http.StatusConflict, "preview_consumed", "confirmation has already been used", false)
	case errActionLimit:
		writeAPIError(w, http.StatusTooManyRequests, "action_limit", "too many actions are in progress", false)
	default:
		writeAPIError(w, http.StatusConflict, "preview_unavailable", "confirmation is unavailable", false)
	}
}
func writeEvictionPreflightError(w http.ResponseWriter, ctx context.Context, err error) {
	result := preflightEvictionResult(err)
	writeJSON(w, ctx, result.status, result.body)
}
func preflightEvictionResult(err error) evictionResult {
	if apierrors.IsNotFound(err) || apierrors.IsConflict(err) {
		return evictionError(http.StatusConflict, "stale_resource", "resource has changed")
	}
	if apierrors.IsForbidden(err) {
		return evictionError(http.StatusForbidden, "cluster_forbidden", "cluster permissions do not allow this action")
	}
	return evictionError(http.StatusServiceUnavailable, "cluster_unavailable", "cluster is unavailable")
}
func dispatchEvictionResult(err error) evictionResult {
	switch {
	case apierrors.IsForbidden(err):
		return evictionError(http.StatusForbidden, "cluster_forbidden", "cluster permissions do not allow this action")
	case apierrors.IsTooManyRequests(err):
		delay, _ := apierrors.SuggestsClientDelay(err)
		result := evictionError(http.StatusTooManyRequests, "eviction_refused", "eviction was refused by disruption budget or cluster throttling")
		result.retryAfter = delay
		return result
	case apierrors.IsConflict(err) || apierrors.IsNotFound(err):
		return evictionError(http.StatusConflict, "stale_resource", "resource has changed")
	case apierrors.IsBadRequest(err):
		return evictionError(http.StatusBadRequest, "eviction_rejected", "eviction was rejected")
	default:
		return evictionError(http.StatusServiceUnavailable, "eviction_outcome_unknown", "eviction outcome is unknown; refresh before deciding whether to try again")
	}
}
func evictionError(status int, code, message string) evictionResult {
	return evictionResult{status: status, body: map[string]APIError{"error": {Code: code, Message: message, Retryable: false}}}
}

// Package companion contains the wire contracts shared by the companion service
// and its browser client. Service behavior is intentionally added by later
// delivery stories.
package companion

import "time"

// ResourceIdentity identifies one Kubernetes object without relying on mutable
// desktop context state. Empty Group denotes the core API group.
type ResourceIdentity struct {
	Context         string `json:"context"`
	Group           string `json:"group"`
	Version         string `json:"version"`
	Resource        string `json:"resource"`
	Namespace       string `json:"namespace"`
	Name            string `json:"name"`
	UID             string `json:"uid"`
	ResourceVersion string `json:"resourceVersion"`
}

// ResourceKind describes an allowlisted Kubernetes resource kind.
type ResourceKind struct {
	Group      string `json:"group"`
	Version    string `json:"version"`
	Resource   string `json:"resource"`
	Kind       string `json:"kind"`
	Label      string `json:"label"`
	Namespaced bool   `json:"namespaced"`
}

// Readiness is a pod readiness summary.
type Readiness struct {
	Ready int `json:"ready"`
	Total int `json:"total"`
}

// ResourceSummary is the compact list representation of a resource.
type ResourceSummary struct {
	Identity  ResourceIdentity `json:"identity"`
	Kind      ResourceKind     `json:"kind"`
	CreatedAt time.Time        `json:"createdAt"`
	Status    *string          `json:"status,omitempty"`
	Ready     *Readiness       `json:"ready,omitempty"`
	Restarts  *int             `json:"restarts,omitempty"`
}

// ResourceMetadata is the deliberately bounded metadata projection used by
// resource details. It omits managed fields and client-side apply payloads.
type ResourceMetadata struct {
	Name              string            `json:"name"`
	Namespace         string            `json:"namespace,omitempty"`
	UID               string            `json:"uid"`
	ResourceVersion   string            `json:"resourceVersion"`
	CreationTimestamp time.Time         `json:"creationTimestamp,omitempty"`
	DeletionTimestamp *time.Time        `json:"deletionTimestamp,omitempty"`
	Labels            map[string]string `json:"labels,omitempty"`
	Annotations       map[string]string `json:"annotations,omitempty"`
	OwnerReferences   []OwnerReference  `json:"ownerReferences,omitempty"`
	Finalizers        []string          `json:"finalizers,omitempty"`
}

type OwnerReference struct {
	Kind       string `json:"kind"`
	Name       string `json:"name"`
	UID        string `json:"uid"`
	Controller bool   `json:"controller"`
}

// ResourceDetail is a generic read-only projection. Object contains only
// sanitized Kubernetes data and is never used for a subsequent mutation.
type ResourceDetail struct {
	Identity ResourceIdentity `json:"identity"`
	Kind     ResourceKind     `json:"kind"`
	Metadata ResourceMetadata `json:"metadata"`
	Spec     any              `json:"spec,omitempty"`
	Status   any              `json:"status,omitempty"`
	Object   map[string]any   `json:"object,omitempty"`
	Pod      *PodView         `json:"pod,omitempty"`
}

type PodView struct {
	Phase      string          `json:"phase"`
	Ready      Readiness       `json:"ready"`
	Restarts   int             `json:"restarts"`
	Node       string          `json:"node,omitempty"`
	Owner      *OwnerReference `json:"owner,omitempty"`
	Containers []PodContainer  `json:"containers"`
}

type PodContainer struct {
	Name      string `json:"name"`
	Image     string `json:"image"`
	Init      bool   `json:"init"`
	Ready     bool   `json:"ready"`
	Restarts  int    `json:"restarts"`
	State     any    `json:"state,omitempty"`
	LastState any    `json:"lastState,omitempty"`
}

// APIError is the safe, typed error envelope exposed by the companion API.
type APIError struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

// PodLogHistory is a deliberately bounded snapshot of one container's recent
// output. Truncated is conservative: it means the companion applied one of its
// safety bounds, not that Kubernetes proved more output exists.
type PodLogHistory struct {
	Text      string `json:"text"`
	Truncated bool   `json:"truncated"`
}

// PodLogFrame is the JSON payload carried by an SSE log event. Text is one
// logical line and is encoded as JSON so workload output cannot forge frames.
type PodLogFrame struct {
	Text      string `json:"text"`
	Truncated bool   `json:"truncated"`
}

// PodLogStatus is the JSON payload carried by an SSE status event.
type PodLogStatus struct {
	State   string `json:"state"`
	Message string `json:"message"`
}

// EvictionOwner is the reviewed controller identity displayed before a pod
// eviction is requested. It is not a mutable desktop selection.
type EvictionOwner struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
	UID  string `json:"uid"`
}

// EvictionPreview is a short lived, session-bound approval for one immutable
// pod identity. A denied preview deliberately has no token or expiry.
type EvictionPreview struct {
	Identity     ResourceIdentity `json:"identity"`
	Category     string           `json:"category"`
	Action       string           `json:"action"`
	Owner        *EvictionOwner   `json:"owner,omitempty"`
	Allowed      bool             `json:"allowed"`
	Reason       string           `json:"reason,omitempty"`
	PreviewToken string           `json:"previewToken"`
	ExpiresAt    string           `json:"expiresAt"`
}

// EvictionOutcome is the safe terminal result retained for idempotent
// request-id replay. Accepted means the API accepted a request, not that the
// pod has terminated.
type EvictionOutcome struct {
	Outcome  string           `json:"outcome"`
	Identity ResourceIdentity `json:"identity,omitempty"`
}

// SessionInfo is authenticated session metadata. ID is a management identifier,
// not a bearer credential. No bearer session token is represented in UI data.
type SessionInfo struct {
	ID             string    `json:"id"`
	Label          string    `json:"label"`
	Browser        string    `json:"browser"`
	PairedAt       time.Time `json:"pairedAt"`
	LastSeen       time.Time `json:"lastSeen"`
	InitialContext string    `json:"initialContext"`
	CSRFToken      string    `json:"csrfToken"`
}

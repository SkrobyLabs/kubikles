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

// APIError is the safe, typed error envelope exposed by the companion API.
type APIError struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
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

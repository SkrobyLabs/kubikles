package companion

import (
	"net/http"

	authorizationv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
)

// The phone can compare these three pod permissions for its own identity.
// This is advisory. Every operation still needs its normal object and RBAC checks.
func (e *serviceEpoch) handleScopeAccess(w http.ResponseWriter, r *http.Request) {
	contextName, ok := requiredQuery(w, r, "context")
	if !ok || !onlyQuery(w, r, "context", "namespace") {
		return
	}
	namespace := r.URL.Query().Get("namespace")
	if namespace != "" && len(validation.IsDNS1123Label(namespace)) != 0 {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "namespace is invalid", false)
		return
	}
	clients, ctx, cancel, ok := e.routeClient(w, r, contextName)
	if !ok {
		return
	}
	defer cancel()
	reviews := clients.Typed.AuthorizationV1().SelfSubjectAccessReviews()
	check := func(verb, subresource string) string {
		if ctx.Err() != nil {
			return "unknown"
		}
		result, err := reviews.Create(ctx, &authorizationv1.SelfSubjectAccessReview{
			Spec: authorizationv1.SelfSubjectAccessReviewSpec{
				ResourceAttributes: &authorizationv1.ResourceAttributes{
					Version: "v1", Resource: "pods", Namespace: namespace, Verb: verb, Subresource: subresource,
				},
			},
		}, metav1.CreateOptions{})
		// Never send raw evaluation errors, rule names or bindings over this API.
		if err != nil || result.Status.EvaluationError != "" {
			return "unknown"
		}
		if result.Status.Allowed && !result.Status.Denied {
			return "allowed"
		}
		return "denied"
	}
	access := map[string]string{
		"pods":     check("list", ""),
		"logs":     check("get", "log"),
		"eviction": check("create", "eviction"),
	}
	writeJSON(w, r.Context(), http.StatusOK, map[string]any{"data": access})
}

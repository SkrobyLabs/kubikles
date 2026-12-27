package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	authv1 "k8s.io/api/authorization/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/validation/path"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
)

// BulkTarget freezes the identity selected in one context. A custom resource
// carries an explicit GVR, even if its plural matches a built-in resource.
type BulkTarget struct {
	Context   string `json:"context"`
	Kind      string `json:"kind"`
	Action    string `json:"action"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	UID       string `json:"uid"`
	Group     string `json:"group,omitempty"`
	Version   string `json:"version,omitempty"`
	Resource  string `json:"resource,omitempty"`
	Revision  int    `json:"revision,omitempty"`
	Updated   string `json:"updated,omitempty"`
}

func (t BulkTarget) resource() (schema.GroupVersionResource, error) {
	if t.Context == "" || !usableUID(t.UID) || t.Name == "" || len(path.IsValidPathSegmentName(t.Name)) > 0 || (t.Namespace != "" && len(path.IsValidPathSegmentName(t.Namespace)) > 0) {
		return schema.GroupVersionResource{}, fmt.Errorf("missing or invalid selection identity")
	}
	if t.Kind == "CustomResource" && t.Action == "delete" {
		if err := ValidateCustomResourceGVR(t.Group, t.Version, t.Resource); err != nil {
			return schema.GroupVersionResource{}, err
		}
		return gvr(t.Group, t.Version, t.Resource), nil
	}
	if t.Kind == "CustomResourceDefinition" && t.Action == "delete" && t.Namespace == "" {
		return gvr("apiextensions.k8s.io", "v1", "customresourcedefinitions"), nil
	}
	supported := false
	switch t.Action {
	case "delete":
		supported = deleters[t.Kind] != nil
	case "evict":
		supported = t.Kind == "Pod"
	case "cordon", "uncordon":
		supported = t.Kind == "Node"
	case "restart":
		supported = t.Kind == "Deployment" || t.Kind == "StatefulSet" || t.Kind == "DaemonSet"
	}
	if supported {
		for _, def := range builtinResources {
			if def.GVR.Resource == kindToResource[t.Kind] && (t.Namespace != "") == def.Namespaced {
				return def.GVR, nil
			}
		}
	}
	return schema.GroupVersionResource{}, fmt.Errorf("unsupported %s target or scope for %s", t.Action, t.Kind)
}

func (t BulkTarget) access(resource schema.GroupVersionResource) *authv1.ResourceAttributes {
	a := &authv1.ResourceAttributes{Group: resource.Group, Version: resource.Version, Resource: resource.Resource, Name: t.Name, Namespace: t.Namespace, Verb: "delete"}
	switch t.Action {
	case "restart", "cordon", "uncordon":
		a.Verb = "patch"
	case "evict":
		a.Verb = "create"
		a.Subresource = "eviction"
	}
	return a
}

// CheckBulkTarget returns an advisory when permission cannot be established.
// A definite denial or stale selection is an error and cannot enter the batch.
func (c *Client) CheckBulkTarget(t BulkTarget) (string, error) {
	resource, err := t.resource()
	if err != nil {
		return "", err
	}
	if IsDebugClusterContext(t.Context) {
		return "", nil
	}
	cs, err := c.getClientForContext(t.Context)
	if err != nil {
		return "", err
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	return checkBulkTarget(ctx, cs, resource, t)
}

func checkBulkTarget(ctx context.Context, cs kubernetes.Interface, resource schema.GroupVersionResource, t BulkTarget) (string, error) {
	access, err := cs.AuthorizationV1().SelfSubjectAccessReviews().Create(ctx, &authv1.SelfSubjectAccessReview{
		Spec: authv1.SelfSubjectAccessReviewSpec{ResourceAttributes: t.access(resource)},
	}, metav1.CreateOptions{})
	warning := ""
	if err != nil || access == nil || (access.Status.EvaluationError != "" && !access.Status.Denied && !access.Status.Allowed) {
		warning = "Access review unavailable"
	} else if access.Status.Denied || !access.Status.Allowed {
		return "", fmt.Errorf("access denied for %s on %s", t.Action, t.Name)
	}
	// Reuse the context's existing authenticated transport. Never deliver object
	// contents to the review dialog, especially for Secret selections.
	raw, err := cs.CoreV1().RESTClient().Get().AbsPath(ResourcePath(resource, t.Namespace), t.Name).
		SetHeader("Accept", "application/json;as=PartialObjectMetadata;g=meta.k8s.io;v=v1,application/json;q=0.9").Do(ctx).Raw()
	if apierrors.IsForbidden(err) {
		return "Cannot re-read identity. The API will enforce the selected UID.", nil
	}
	if err != nil {
		return "", err
	}
	var obj metav1.PartialObjectMetadata
	if err := json.Unmarshal(raw, &obj); err != nil {
		return "", err
	}
	if string(obj.UID) != t.UID {
		return "", &ObjectReplacedError{Kind: t.Kind, Name: t.Name, Namespace: t.Namespace}
	}
	if obj.DeletionTimestamp != nil {
		return "", fmt.Errorf("already terminating")
	}
	return warning, nil
}

// ApplyBulkTarget keeps the selected context all the way to the client call.
// Delete and eviction use native preconditions. Merge patches include the
// immutable UID, so the API cannot patch a replacement under the same name.
func (c *Client) ApplyBulkTarget(t BulkTarget) error {
	if _, err := t.resource(); err != nil {
		return err
	}
	if t.Kind == "CustomResource" {
		return c.DeleteCustomResourceChecked(t.Context, t.Group, t.Version, t.Resource, t.Namespace, t.Name, t.UID)
	}
	if t.Kind == "CustomResourceDefinition" {
		return c.DeleteCRDChecked(t.Context, t.Name, t.UID)
	}
	if t.Action == "delete" {
		return c.DeleteObjectChecked(t.Context, t.Kind, t.Namespace, t.Name, t.UID)
	}
	if t.Action == "evict" {
		return c.EvictPodChecked(t.Context, t.Namespace, t.Name, t.UID)
	}
	cs, err := c.getClientForContext(t.Context)
	if err != nil {
		return err
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	return patchBulkTarget(ctx, cs, t)
}

func patchBulkTarget(ctx context.Context, cs kubernetes.Interface, t BulkTarget) error {
	spec := map[string]any{"unschedulable": t.Action == "cordon"}
	if t.Action == "restart" {
		spec = map[string]any{"template": map[string]any{"metadata": map[string]any{"annotations": map[string]string{"kubectl.kubernetes.io/restartedAt": time.Now().UTC().Format(time.RFC3339Nano)}}}}
	}
	patch, err := json.Marshal(map[string]any{"metadata": map[string]string{"uid": t.UID}, "spec": spec})
	if err != nil {
		return err
	}
	switch t.Kind {
	case "Node":
		_, err = cs.CoreV1().Nodes().Patch(ctx, t.Name, types.MergePatchType, patch, metav1.PatchOptions{})
	case "Deployment":
		_, err = cs.AppsV1().Deployments(t.Namespace).Patch(ctx, t.Name, types.MergePatchType, patch, metav1.PatchOptions{})
	case "StatefulSet":
		_, err = cs.AppsV1().StatefulSets(t.Namespace).Patch(ctx, t.Name, types.MergePatchType, patch, metav1.PatchOptions{})
	case "DaemonSet":
		_, err = cs.AppsV1().DaemonSets(t.Namespace).Patch(ctx, t.Name, types.MergePatchType, patch, metav1.PatchOptions{})
	default:
		return fmt.Errorf("unsupported patch target")
	}
	if apierrors.IsInvalid(err) {
		if _, found := apierrors.StatusCause(err, metav1.CauseTypeFieldValueInvalid); found {
			if status, ok := err.(apierrors.APIStatus); ok && status.Status().Details != nil {
				for _, cause := range status.Status().Details.Causes {
					if cause.Field == "metadata.uid" {
						return &ObjectReplacedError{Kind: t.Kind, Name: t.Name, Namespace: t.Namespace, Err: err}
					}
				}
			}
		}
	}
	return wrapReplaced(err, t.UID, t.Kind, t.Namespace, t.Name)
}

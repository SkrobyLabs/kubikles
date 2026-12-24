package k8s

import (
	"context"
	"errors"
	"fmt"
	"strings"

	policyv1 "k8s.io/api/policy/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
)

// Identity-checked destructive calls.
//
// A list row names an object by name, but a name can be reused: a StatefulSet
// pod that is deleted and recreated between selection and action has the same
// name and a different UID. When the caller knows the UID of the object it
// selected, every destructive call below sends it as a precondition so the API
// server rejects the call for any other object. An empty UID (or a synthetic
// "namespace/name" key, which is not a UID) means "no precondition": the call
// behaves exactly like the legacy by-name call.

// ObjectReplacedError reports that the object the caller selected no longer
// exists under its name: another object (a different UID) took its place.
// Nothing was deleted.
type ObjectReplacedError struct {
	Kind      string
	Namespace string
	Name      string
	Err       error
}

func (e *ObjectReplacedError) Error() string {
	return fmt.Sprintf("%s %s was replaced since it was selected; nothing was deleted", e.Kind, e.Name)
}

func (e *ObjectReplacedError) Unwrap() error { return e.Err }

// usableUID reports whether id can be sent as a UID precondition.
func usableUID(id string) bool {
	return id != "" && !strings.Contains(id, "/")
}

// deleteOptionsWithUID returns delete options carrying a UID precondition, or
// zero options when uid is empty or not a real UID.
func deleteOptionsWithUID(uid string) metav1.DeleteOptions {
	if !usableUID(uid) {
		return metav1.DeleteOptions{}
	}
	u := types.UID(uid)
	return metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &u}}
}

// isPreconditionConflict reports whether err is the API server rejecting a
// call because the UID precondition did not match (HTTP 409, reason Conflict,
// "Precondition failed: UID in precondition: ..., UID in object meta: ...").
func isPreconditionConflict(err error) bool {
	if err == nil || !apierrors.IsConflict(err) {
		return false
	}
	return strings.Contains(strings.ToLower(err.Error()), "precondition")
}

// wrapReplaced converts a precondition conflict into an ObjectReplacedError.
// Other errors pass through unchanged.
func wrapReplaced(err error, uid, kind, namespace, name string) error {
	if usableUID(uid) && isPreconditionConflict(err) {
		return &ObjectReplacedError{Kind: kind, Namespace: namespace, Name: name, Err: err}
	}
	return err
}

// isObjectReplaced (test helper) reports whether err is (or wraps) an ObjectReplacedError.
func isObjectReplaced(err error) bool {
	var r *ObjectReplacedError
	return errors.As(err, &r)
}

// deleteJob deletes a Job and its pods. For batch/v1 Jobs the API server
// orphans the pods unless the caller sets a propagation policy.
func deleteJob(ctx context.Context, cs kubernetes.Interface, namespace, name string, opts metav1.DeleteOptions) error {
	if opts.PropagationPolicy == nil {
		policy := metav1.DeletePropagationBackground
		opts.PropagationPolicy = &policy
	}
	return cs.BatchV1().Jobs(namespace).Delete(ctx, name, opts)
}

type deleteFunc func(ctx context.Context, cs kubernetes.Interface, namespace, name string, opts metav1.DeleteOptions) error

// deleters maps a Kind to its typed delete call. Typed calls (not the dynamic
// client) keep the debug cluster and the fake clientset working.
var deleters = map[string]deleteFunc{
	"Pod": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.CoreV1().Pods(ns).Delete(ctx, n, o)
	},
	"ReplicaSet": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.AppsV1().ReplicaSets(ns).Delete(ctx, n, o)
	},
	"Deployment": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.AppsV1().Deployments(ns).Delete(ctx, n, o)
	},
	"StatefulSet": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.AppsV1().StatefulSets(ns).Delete(ctx, n, o)
	},
	"DaemonSet": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.AppsV1().DaemonSets(ns).Delete(ctx, n, o)
	},
	"Job": deleteJob,
	"CronJob": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.BatchV1().CronJobs(ns).Delete(ctx, n, o)
	},
	"Service": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.CoreV1().Services(ns).Delete(ctx, n, o)
	},
	"Ingress": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.NetworkingV1().Ingresses(ns).Delete(ctx, n, o)
	},
	"IngressClass": func(ctx context.Context, cs kubernetes.Interface, _, n string, o metav1.DeleteOptions) error {
		return cs.NetworkingV1().IngressClasses().Delete(ctx, n, o)
	},
	"NetworkPolicy": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.NetworkingV1().NetworkPolicies(ns).Delete(ctx, n, o)
	},
	"HorizontalPodAutoscaler": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.AutoscalingV2().HorizontalPodAutoscalers(ns).Delete(ctx, n, o)
	},
	"PodDisruptionBudget": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.PolicyV1().PodDisruptionBudgets(ns).Delete(ctx, n, o)
	},
	"ResourceQuota": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.CoreV1().ResourceQuotas(ns).Delete(ctx, n, o)
	},
	"LimitRange": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.CoreV1().LimitRanges(ns).Delete(ctx, n, o)
	},
	"Endpoints": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.CoreV1().Endpoints(ns).Delete(ctx, n, o)
	},
	"EndpointSlice": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.DiscoveryV1().EndpointSlices(ns).Delete(ctx, n, o)
	},
	"Role": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.RbacV1().Roles(ns).Delete(ctx, n, o)
	},
	"ClusterRole": func(ctx context.Context, cs kubernetes.Interface, _, n string, o metav1.DeleteOptions) error {
		return cs.RbacV1().ClusterRoles().Delete(ctx, n, o)
	},
	"RoleBinding": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.RbacV1().RoleBindings(ns).Delete(ctx, n, o)
	},
	"ClusterRoleBinding": func(ctx context.Context, cs kubernetes.Interface, _, n string, o metav1.DeleteOptions) error {
		return cs.RbacV1().ClusterRoleBindings().Delete(ctx, n, o)
	},
	"ServiceAccount": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.CoreV1().ServiceAccounts(ns).Delete(ctx, n, o)
	},
	"CSIDriver": func(ctx context.Context, cs kubernetes.Interface, _, n string, o metav1.DeleteOptions) error {
		return cs.StorageV1().CSIDrivers().Delete(ctx, n, o)
	},
	"CSINode": func(ctx context.Context, cs kubernetes.Interface, _, n string, o metav1.DeleteOptions) error {
		return cs.StorageV1().CSINodes().Delete(ctx, n, o)
	},
	"PriorityClass": func(ctx context.Context, cs kubernetes.Interface, _, n string, o metav1.DeleteOptions) error {
		return cs.SchedulingV1().PriorityClasses().Delete(ctx, n, o)
	},
	"Lease": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.CoordinationV1().Leases(ns).Delete(ctx, n, o)
	},
	"Event": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.CoreV1().Events(ns).Delete(ctx, n, o)
	},
	"PersistentVolumeClaim": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.CoreV1().PersistentVolumeClaims(ns).Delete(ctx, n, o)
	},
	"PersistentVolume": func(ctx context.Context, cs kubernetes.Interface, _, n string, o metav1.DeleteOptions) error {
		return cs.CoreV1().PersistentVolumes().Delete(ctx, n, o)
	},
	"StorageClass": func(ctx context.Context, cs kubernetes.Interface, _, n string, o metav1.DeleteOptions) error {
		return cs.StorageV1().StorageClasses().Delete(ctx, n, o)
	},
	"Namespace": func(ctx context.Context, cs kubernetes.Interface, _, n string, o metav1.DeleteOptions) error {
		return cs.CoreV1().Namespaces().Delete(ctx, n, o)
	},
	"Node": func(ctx context.Context, cs kubernetes.Interface, _, n string, o metav1.DeleteOptions) error {
		return cs.CoreV1().Nodes().Delete(ctx, n, o)
	},
	"ValidatingWebhookConfiguration": func(ctx context.Context, cs kubernetes.Interface, _, n string, o metav1.DeleteOptions) error {
		return cs.AdmissionregistrationV1().ValidatingWebhookConfigurations().Delete(ctx, n, o)
	},
	"MutatingWebhookConfiguration": func(ctx context.Context, cs kubernetes.Interface, _, n string, o metav1.DeleteOptions) error {
		return cs.AdmissionregistrationV1().MutatingWebhookConfigurations().Delete(ctx, n, o)
	},
	"ConfigMap": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.CoreV1().ConfigMaps(ns).Delete(ctx, n, o)
	},
	"Secret": func(ctx context.Context, cs kubernetes.Interface, ns, n string, o metav1.DeleteOptions) error {
		return cs.CoreV1().Secrets(ns).Delete(ctx, n, o)
	},
}

// checkedDeleteKinds (test helper) lists the kinds DeleteObjectChecked accepts.
func checkedDeleteKinds() []string {
	out := make([]string, 0, len(deleters))
	for k := range deleters {
		out = append(out, k)
	}
	return out
}

// deleteChecked deletes one object of a built-in kind, sending uid as a
// precondition when it is a real UID. A mismatch comes back as an
// ObjectReplacedError.
func deleteChecked(ctx context.Context, cs kubernetes.Interface, kind, namespace, name, uid string, grace *int64) error {
	del, ok := deleters[kind]
	if !ok {
		return fmt.Errorf("deleting %s is not supported with an identity check", kind)
	}
	opts := deleteOptionsWithUID(uid)
	opts.GracePeriodSeconds = grace
	return wrapReplaced(del(ctx, cs, namespace, name, opts), uid, kind, namespace, name)
}

// DeleteObjectChecked deletes a built-in object by kind. uid, when it is a
// real UID, is sent as a precondition.
func (c *Client) DeleteObjectChecked(contextName, kind, namespace, name, uid string) error {
	cs, err := c.getClientForContext(contextName)
	if err != nil {
		return fmt.Errorf("failed to get client for context %s: %w", contextName, err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	return deleteChecked(ctx, cs, kind, namespace, name, uid, nil)
}

// ForceDeletePodChecked deletes a pod with a zero grace period, with the same
// optional UID precondition.
func (c *Client) ForceDeletePodChecked(contextName, namespace, name, uid string) error {
	cs, err := c.getClientForContext(contextName)
	if err != nil {
		return fmt.Errorf("failed to get client for context %s: %w", contextName, err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	zero := int64(0)
	return deleteChecked(ctx, cs, "Pod", namespace, name, uid, &zero)
}

// evictChecked evicts a pod through the Eviction API with an optional UID
// precondition in the eviction's delete options.
func evictChecked(ctx context.Context, cs kubernetes.Interface, namespace, name, uid string) error {
	eviction := &policyv1.Eviction{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: namespace},
	}
	if usableUID(uid) {
		opts := deleteOptionsWithUID(uid)
		eviction.DeleteOptions = &opts
	}
	err := cs.CoreV1().Pods(namespace).EvictV1(ctx, eviction)
	return wrapReplaced(err, uid, "Pod", namespace, name)
}

// EvictPodChecked evicts a pod, rejecting the call when the pod is no longer
// the one with uid.
func (c *Client) EvictPodChecked(contextName, namespace, name, uid string) error {
	cs, err := c.getClientForContext(contextName)
	if err != nil {
		return fmt.Errorf("failed to get client for context %s: %w", contextName, err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	return evictChecked(ctx, cs, namespace, name, uid)
}

// deleteDynamicChecked deletes a custom resource (or any dynamic resource)
// with an optional UID precondition. kind is only used in messages.
func deleteDynamicChecked(ctx context.Context, dc dynamic.Interface, gvr schema.GroupVersionResource, kind, namespace, name, uid string) error {
	opts := deleteOptionsWithUID(uid)
	var err error
	if namespace != "" {
		err = dc.Resource(gvr).Namespace(namespace).Delete(ctx, name, opts)
	} else {
		err = dc.Resource(gvr).Delete(ctx, name, opts)
	}
	return wrapReplaced(err, uid, kind, namespace, name)
}

// DeleteCustomResourceChecked deletes a custom resource instance with an
// optional UID precondition.
func (c *Client) DeleteCustomResourceChecked(contextName, group, version, resource, namespace, name, uid string) error {
	if err := ValidateCustomResourceGVR(group, version, resource); err != nil {
		return err
	}
	dc, err := c.getDynamicClientForContext(contextName)
	if err != nil {
		return fmt.Errorf("failed to get dynamic client for context %s: %w", contextName, err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	gvr := schema.GroupVersionResource{Group: group, Version: version, Resource: resource}
	return deleteDynamicChecked(ctx, dc, gvr, resource, namespace, name, uid)
}

// DeleteCRDChecked deletes a CustomResourceDefinition with an optional UID
// precondition.
func (c *Client) DeleteCRDChecked(contextName, name, uid string) error {
	cs, err := c.getApiExtensionsClientForContext(contextName)
	if err != nil {
		return fmt.Errorf("failed to get apiextensions client for context %s: %w", contextName, err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	err = cs.ApiextensionsV1().CustomResourceDefinitions().Delete(ctx, name, deleteOptionsWithUID(uid))
	return wrapReplaced(err, uid, "CustomResourceDefinition", "", name)
}

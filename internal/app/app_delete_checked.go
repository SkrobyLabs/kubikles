package app

import (
	"fmt"
	"time"

	"kubikles/pkg/debug"
	"kubikles/pkg/helm"
	"kubikles/pkg/k8s"
)

// Identity-checked destructive bindings. Each takes the uid of the object the
// user selected; an empty uid (legacy list rows without one) means no
// precondition, and a uid that no longer matches the object under that name is
// reported as "<kind> <name> was replaced since it was selected; nothing was
// deleted". The by-name bindings (DeletePod, EvictPod, ...) are unchanged.

// DeleteObjectWithUID deletes a built-in object of the given Kind (for example
// "Pod", "StatefulSet", "Node") and sends uid as a precondition.
func (a *App) DeleteObjectWithUID(kind, namespace, name, uid string) error {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("DeleteObjectWithUID called", map[string]interface{}{"context": currentContext, "kind": kind, "namespace": namespace, "name": name, "uid": uid})
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.DeleteObjectChecked(currentContext, kind, namespace, name, uid)
}

// ForceDeletePodWithUID force deletes (zero grace period) a pod with a UID precondition.
func (a *App) ForceDeletePodWithUID(namespace, name, uid string) error {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("ForceDeletePodWithUID called", map[string]interface{}{"context": currentContext, "namespace": namespace, "name": name, "uid": uid})
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.ForceDeletePodChecked(currentContext, namespace, name, uid)
}

// EvictPodWithUID evicts a pod through the Eviction API with a UID precondition.
func (a *App) EvictPodWithUID(namespace, name, uid string) error {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("EvictPodWithUID called", map[string]interface{}{"context": currentContext, "namespace": namespace, "name": name, "uid": uid})
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.EvictPodChecked(currentContext, namespace, name, uid)
}

// DeleteCustomResourceWithUID deletes a custom resource instance with a UID precondition.
func (a *App) DeleteCustomResourceWithUID(group, version, resource, namespace, name, uid string) error {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("DeleteCustomResourceWithUID called", map[string]interface{}{"context": currentContext, "group": group, "version": version, "resource": resource, "namespace": namespace, "name": name, "uid": uid})
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.DeleteCustomResourceChecked(currentContext, group, version, resource, namespace, name, uid)
}

// DeleteCRDWithUID deletes a CustomResourceDefinition with a UID precondition.
func (a *App) DeleteCRDWithUID(name, uid string) error {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("DeleteCRDWithUID called", map[string]interface{}{"context": currentContext, "name": name, "uid": uid})
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.DeleteCRDChecked(currentContext, name, uid)
}

// Helm release names have no Kubernetes UID. Compare the observed revision
// and deployment timestamp again immediately before a plugin-authorized uninstall.
func (a *App) bulkHelmWriter(t k8s.BulkTarget) (*helm.Client, error) {
	if t.Action != "delete" || t.Revision < 1 || t.Name == "" || t.Namespace == "" {
		return nil, fmt.Errorf("incomplete release selection")
	}
	observed, err := time.Parse(time.RFC3339Nano, t.Updated)
	if err != nil {
		return nil, fmt.Errorf("missing release timestamp")
	}
	writer, err := a.helmReleaseWriter()
	if err != nil {
		return nil, err
	}
	actual, err := writer.GetRelease(t.Context, t.Namespace, t.Name)
	if err != nil {
		return nil, err
	}
	if actual == nil || actual.Revision != t.Revision || !actual.Updated.Equal(observed) {
		return nil, fmt.Errorf("release was replaced since it was selected or its revision changed")
	}
	return writer, nil
}

func (a *App) CheckBulkTarget(t k8s.BulkTarget) (string, error) {
	if a.k8sClient == nil || t.Context == "" || t.Context != a.GetCurrentContext() {
		return "", fmt.Errorf("active context changed")
	}
	if t.Kind == "HelmRelease" {
		_, err := a.bulkHelmWriter(t)
		return "", err
	}
	return a.k8sClient.CheckBulkTarget(t)
}

func (a *App) ApplyBulkTarget(t k8s.BulkTarget) error {
	if a.k8sClient == nil || t.Context == "" || t.Context != a.GetCurrentContext() {
		return fmt.Errorf("active context changed")
	}
	if t.Kind == "HelmRelease" {
		writer, err := a.bulkHelmWriter(t)
		if err != nil {
			return err
		}
		return writer.Uninstall(t.Context, t.Namespace, t.Name)
	}
	return a.k8sClient.ApplyBulkTarget(t)
}

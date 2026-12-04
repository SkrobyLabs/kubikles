package main

import (
	"fmt"

	"kubikles/pkg/debug"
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

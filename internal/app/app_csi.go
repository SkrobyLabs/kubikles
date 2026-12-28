package app

import (
	"fmt"

	storagev1 "k8s.io/api/storage/v1"

	"kubikles/pkg/debug"
	"kubikles/pkg/k8s"
)

// =============================================================================
// CSI
// =============================================================================

func (a *App) ListCSIDrivers(requestId string) ([]storagev1.CSIDriver, error) {
	currentContext := a.GetCurrentContext()
	if a.k8sClient == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}
	if requestId != "" {
		ctx, seq := a.startResourceListRequest(requestId)
		defer a.listRequestManager.CompleteRequest(requestId, seq)

		result, err := a.k8sClient.ListCSIDriversWithContext(ctx, currentContext, a.listProgressCallback("csidrivers"))
		if err == k8s.ErrRequestCancelled {
			return nil, nil
		}
		return result, err
	}
	return a.k8sClient.ListCSIDrivers(currentContext)
}

func (a *App) GetCSIDriverYaml(name string) (string, error) {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("GetCSIDriverYaml called", map[string]interface{}{"context": currentContext, "name": name})
	if a.k8sClient == nil {
		return "", fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.GetCSIDriverYaml(currentContext, name)
}

func (a *App) UpdateCSIDriverYaml(name, yamlContent string) error {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("UpdateCSIDriverYaml called", map[string]interface{}{"context": currentContext, "name": name})
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.UpdateCSIDriverYaml(currentContext, name, yamlContent)
}

func (a *App) DeleteCSIDriver(name string) error {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("DeleteCSIDriver called", map[string]interface{}{"context": currentContext, "name": name})
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.DeleteCSIDriver(currentContext, name)
}

// CSINode operations (cluster-scoped)
func (a *App) ListCSINodes(requestId string) ([]storagev1.CSINode, error) {
	currentContext := a.GetCurrentContext()
	if a.k8sClient == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}
	if requestId != "" {
		ctx, seq := a.startResourceListRequest(requestId)
		defer a.listRequestManager.CompleteRequest(requestId, seq)

		result, err := a.k8sClient.ListCSINodesWithContext(ctx, currentContext, a.listProgressCallback("csinodes"))
		if err == k8s.ErrRequestCancelled {
			return nil, nil
		}
		return result, err
	}
	return a.k8sClient.ListCSINodes(currentContext)
}

func (a *App) GetCSINodeYaml(name string) (string, error) {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("GetCSINodeYaml called", map[string]interface{}{"context": currentContext, "name": name})
	if a.k8sClient == nil {
		return "", fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.GetCSINodeYaml(currentContext, name)
}

func (a *App) UpdateCSINodeYaml(name, yamlContent string) error {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("UpdateCSINodeYaml called", map[string]interface{}{"context": currentContext, "name": name})
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.UpdateCSINodeYaml(currentContext, name, yamlContent)
}

func (a *App) DeleteCSINode(name string) error {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("DeleteCSINode called", map[string]interface{}{"context": currentContext, "name": name})
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.DeleteCSINode(currentContext, name)
}

// ApplyYAML creates a resource from YAML content
func (a *App) ApplyYAML(yamlContent string) error {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("ApplyYAML called", map[string]interface{}{"context": currentContext})
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.ApplyYAML(currentContext, yamlContent)
}

// The modal captures the destination when opened. Both calls reject a stale
// destination and pass that exact name through to the dynamic client.
func (a *App) checkCreateTarget(target string) error {
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	if target == "" || target != a.GetCurrentContext() {
		return fmt.Errorf("active context changed, reopen the draft from the intended context")
	}
	return nil
}

func (a *App) CheckManifest(target, content string) ([]map[string]string, error) {
	if err := a.checkCreateTarget(target); err != nil {
		return nil, err
	}
	return a.k8sClient.ReviewYAML(target, content)
}

func (a *App) CreateResourceYAML(target, content string) error {
	if err := a.checkCreateTarget(target); err != nil {
		return err
	}
	return a.k8sClient.ApplyYAML(target, content)
}

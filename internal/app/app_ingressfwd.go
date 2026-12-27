package app

import (
	"context"
	"errors"
	"fmt"

	"kubikles/pkg/debug"
)

// =============================================================================
// Ingress Forwarding
// =============================================================================

const (
	ingressForwardingID = "ingress-forwarding"
	ingressStart        = "ingress.forward.start"
)

var ingressForwardingPlugin = bundledPlugin{
	id: ingressForwardingID, name: "Ingress Forwarding",
	description: "Route ingress traffic to local ports. Manage wildcard profiles, local DNS and legacy hosts entries.",
	permissions: map[string]bool{ingressStart: true},
	switchLive: func(a *App, enabled bool) string {
		// Keep the managers stable for in-flight reads and shutdown. Only the
		// monitor runs between activation and deactivation. No profile autostarts.
		if !enabled {
			if a.ingressMonitorCancel != nil {
				a.ingressMonitorCancel()
				a.ingressMonitorCancel = nil
			}
			return ""
		}
		if a.ingressForwardManager == nil {
			a.ingressForwardManager = NewIngressForwardManager(a)
		}
		if a.ingressProfiles == nil {
			a.ingressProfiles = NewIngressProfileManager(a)
		}
		ctx, cancel := context.WithCancel(a.ingressProfiles.ctx)
		a.ingressMonitorCancel = cancel
		go a.ingressProfiles.monitor(ctx)
		return ""
	},
	canDisable: func(a *App) error {
		// Never wait behind a privilege prompt or a pending start while the
		// plugin host lock is held. A new operation checks activation under
		// the same lock before it can publish routes or change configuration.
		busy := errors.New("Ingress Forwarding is busy. Finish or cancel the operation and try again.")
		if !a.ingressChanges.TryLock() {
			return busy
		}
		defer a.ingressChanges.Unlock()
		// The status monitor and performance snapshots can also hold these locks.
		if !a.ingressProfiles.mu.TryLock() {
			return busy
		}
		defer a.ingressProfiles.mu.Unlock()
		if !a.ingressForwardManager.mutex.TryRLock() {
			return busy
		}
		defer a.ingressForwardManager.mutex.RUnlock()
		if a.ingressForwardManager.state.Active || a.ingressProfiles.hasActiveLocked() {
			return errors.New("Stop ingress forwards and finish cleanup in Network → Ingress Forwards before disabling this plugin.")
		}
		return nil
	},
}

// Changes can run concurrently so a Stop can always cancel a pending Start.
// ingressStartMu separately coordinates wildcard and legacy ownership.
func (a *App) beginIngressChange(permission string) error {
	a.ingressChanges.RLock()
	if err := a.plugins.require(ingressForwardingID, permission); err != nil {
		a.ingressChanges.RUnlock()
		return err
	}
	return nil
}

// GetIngressForwardState returns the current ingress forward state
func (a *App) GetIngressForwardState() IngressForwardState {
	debug.LogPortforward("GetIngressForwardState called", nil)
	if !a.plugins.isActive(ingressForwardingID) || a.ingressForwardManager == nil {
		return IngressForwardState{Active: false, Status: "stopped"}
	}
	return a.ingressForwardManager.GetState()
}

// DetectIngressController finds the ingress controller in the cluster
func (a *App) DetectIngressController() (*IngressController, error) {
	if err := a.plugins.require(ingressForwardingID, ""); err != nil {
		return nil, err
	}
	debug.LogPortforward("DetectIngressController called", nil)
	if a.ingressForwardManager == nil {
		return nil, fmt.Errorf("ingress forward manager not initialized")
	}
	return a.ingressForwardManager.DetectIngressController()
}

// CollectIngressHostnames collects all unique hostnames from ingresses
func (a *App) CollectIngressHostnames(namespaces []string) ([]string, error) {
	if err := a.plugins.require(ingressForwardingID, ""); err != nil {
		return nil, err
	}
	debug.LogPortforward("CollectIngressHostnames called", map[string]interface{}{"namespaces": namespaces})
	if a.ingressForwardManager == nil {
		return nil, fmt.Errorf("ingress forward manager not initialized")
	}
	return a.ingressForwardManager.CollectIngressHostnames(namespaces)
}

// StartIngressForward starts ingress forwarding with the given controller
func (a *App) StartIngressForward(controller IngressController, namespaces []string) error {
	a.ingressStartMu.Lock()
	defer a.ingressStartMu.Unlock()
	if err := a.beginIngressChange(ingressStart); err != nil {
		return err
	}
	defer a.ingressChanges.RUnlock()
	debug.LogPortforward("StartIngressForward called", map[string]interface{}{"controllerNamespace": controller.Namespace, "controllerName": controller.Name, "namespaces": namespaces})
	if a.ingressForwardManager == nil {
		return fmt.Errorf("ingress forward manager not initialized")
	}
	if a.ingressProfiles != nil && a.ingressProfiles.HasActive() {
		return fmt.Errorf("stop wildcard ingress profiles and finish DNS cleanup before starting legacy ingress forwarding")
	}
	return a.ingressForwardManager.Start(&controller, namespaces)
}

// StopIngressForward stops ingress forwarding and cleans up hosts file
func (a *App) StopIngressForward() error {
	a.ingressStartMu.Lock()
	defer a.ingressStartMu.Unlock()
	if err := a.beginIngressChange(""); err != nil {
		return err
	}
	defer a.ingressChanges.RUnlock()
	debug.LogPortforward("StopIngressForward called", nil)
	if a.ingressForwardManager == nil {
		return fmt.Errorf("ingress forward manager not initialized")
	}
	return a.ingressForwardManager.Stop()
}

// RefreshIngressHostnames re-collects hostnames and updates the hosts file
func (a *App) RefreshIngressHostnames(namespaces []string) error {
	a.ingressStartMu.Lock()
	defer a.ingressStartMu.Unlock()
	if err := a.beginIngressChange(ingressStart); err != nil {
		return err
	}
	defer a.ingressChanges.RUnlock()
	debug.LogPortforward("RefreshIngressHostnames called", map[string]interface{}{"namespaces": namespaces})
	if a.ingressForwardManager == nil {
		return fmt.Errorf("ingress forward manager not initialized")
	}
	return a.ingressForwardManager.RefreshHostnames(namespaces)
}

// GetManagedHosts returns the currently managed hosts file entries
func (a *App) GetManagedHosts() ([]string, error) {
	if err := a.plugins.require(ingressForwardingID, ""); err != nil {
		return nil, err
	}
	debug.LogPortforward("GetManagedHosts called", nil)
	if a.ingressForwardManager == nil {
		return nil, fmt.Errorf("ingress forward manager not initialized")
	}
	entries, err := a.ingressForwardManager.GetManagedHosts()
	if err != nil {
		return nil, err
	}
	hostnames := make([]string, len(entries))
	for i, e := range entries {
		hostnames[i] = e.Hostname
	}
	return hostnames, nil
}

// GetPodPorts returns the container ports for a pod
func (a *App) GetPodPorts(namespace, podName string) ([]int32, error) {
	currentContext := a.GetCurrentContext()
	debug.LogPortforward("GetPodPorts called", map[string]interface{}{"context": currentContext, "namespace": namespace, "pod": podName})
	if a.k8sClient == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.GetPodContainerPorts(currentContext, namespace, podName)
}

// GetServicePorts returns the ports exposed by a service
func (a *App) GetServicePorts(namespace, serviceName string) ([]int32, error) {
	currentContext := a.GetCurrentContext()
	debug.LogPortforward("GetServicePorts called", map[string]interface{}{"context": currentContext, "namespace": namespace, "service": serviceName})
	if a.k8sClient == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.GetServicePorts(currentContext, namespace, serviceName)
}

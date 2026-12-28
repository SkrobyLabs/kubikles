package app

import (
	"fmt"

	"kubikles/pkg/debug"
)

// =============================================================================
// Port Forwarding
// =============================================================================

// GetPortForwardConfigs returns all port forward configurations, optionally filtered by context
func (a *App) GetPortForwardConfigs(contextFilter string) []PortForwardConfig {
	debug.LogPortforward("GetPortForwardConfigs called", map[string]interface{}{"contextFilter": contextFilter})
	if a.portForwardManager == nil {
		return []PortForwardConfig{}
	}
	return a.portForwardManager.GetConfigs(contextFilter)
}

// GetActivePortForwards returns all active port forwards
func (a *App) GetActivePortForwards() []ActivePortForward {
	debug.LogPortforward("GetActivePortForwards called", nil)
	if a.portForwardManager == nil {
		return []ActivePortForward{}
	}
	return a.portForwardManager.GetActiveForwards()
}

// AddPortForwardConfig adds a new port forward configuration
func (a *App) AddPortForwardConfig(cfg PortForwardConfig) (*PortForwardConfig, error) {
	debug.LogPortforward("AddPortForwardConfig called", map[string]interface{}{"context": cfg.Context, "namespace": cfg.Namespace, "type": cfg.ResourceType, "name": cfg.ResourceName, "localPort": cfg.LocalPort, "remotePort": cfg.RemotePort})
	if a.portForwardManager == nil {
		return nil, fmt.Errorf("port forward manager not initialized")
	}
	if cfg.IngressProfileID != "" {
		return nil, fmt.Errorf("ingress tunnels must be managed through Ingress Forwards")
	}
	if err := a.checkUserPortForward(cfg.ID); err != nil {
		return nil, err
	}
	return a.portForwardManager.AddConfig(cfg)
}

// UpdatePortForwardConfig updates an existing port forward configuration
func (a *App) UpdatePortForwardConfig(cfg PortForwardConfig) error {
	debug.LogPortforward("UpdatePortForwardConfig called", map[string]interface{}{"id": cfg.ID})
	if a.portForwardManager == nil {
		return fmt.Errorf("port forward manager not initialized")
	}
	if cfg.IngressProfileID != "" {
		return fmt.Errorf("ingress tunnels must be managed through Ingress Forwards")
	}
	if err := a.checkUserPortForward(cfg.ID); err != nil {
		return err
	}
	return a.portForwardManager.UpdateConfig(cfg)
}

// DeletePortForwardConfig deletes a port forward configuration
func (a *App) DeletePortForwardConfig(configID string) error {
	debug.LogPortforward("DeletePortForwardConfig called", map[string]interface{}{"id": configID})
	if a.portForwardManager == nil {
		return fmt.Errorf("port forward manager not initialized")
	}
	if err := a.checkUserPortForward(configID); err != nil {
		return err
	}
	return a.portForwardManager.DeleteConfig(configID)
}

// StartPortForward starts a port forward
func (a *App) StartPortForward(configID string) error {
	debug.LogPortforward("StartPortForward called", map[string]interface{}{"id": configID})
	if a.portForwardManager == nil {
		return fmt.Errorf("port forward manager not initialized")
	}
	if err := a.checkUserPortForward(configID); err != nil {
		return err
	}
	return a.portForwardManager.Start(configID)
}

// StopPortForward stops a port forward
func (a *App) StopPortForward(configID string) error {
	debug.LogPortforward("StopPortForward called", map[string]interface{}{"id": configID})
	if a.portForwardManager == nil {
		return fmt.Errorf("port forward manager not initialized")
	}
	if err := a.checkUserPortForward(configID); err != nil {
		return err
	}
	return a.portForwardManager.Stop(configID)
}

// StopAllPortForwards stops all active port forwards
func (a *App) StopAllPortForwards() {
	debug.LogPortforward("StopAllPortForwards called", nil)
	if a.portForwardManager == nil {
		return
	}
	forwards := a.portForwardManager.GetActiveForwards()
	for i := range forwards {
		_ = a.portForwardManager.Stop(forwards[i].Config.ID)
	}
}

// The public APIs cannot mutate one child of an ingress profile independently
// of its DNS and other tunnels. The manager's internal methods remain usable.
func (a *App) checkUserPortForward(id string) error {
	a.portForwardManager.mutex.RLock()
	defer a.portForwardManager.mutex.RUnlock()
	if config := a.portForwardManager.configs[id]; config != nil && config.IngressProfileID != "" {
		return fmt.Errorf("this tunnel belongs to an ingress profile; use Ingress Forwards")
	}
	return nil
}

// CheckPortForwardBinding returns the requested port when available, otherwise
// a suggested alternative. Zero requests an ephemeral suggestion.
func (a *App) CheckPortForwardBinding(id, address string, port int) (int, error) {
	if a.portForwardManager == nil {
		return 0, fmt.Errorf("port forward manager not initialized")
	}
	return a.portForwardManager.checkBinding(id, address, port)
}

func (a *App) GetForwardTargetPorts(contextName, namespace, resourceType, name string) ([]int32, error) {
	if a.k8sClient == nil || contextName == "" || name == "" || namespace == "" {
		return nil, fmt.Errorf("select a context and a named target")
	}
	switch resourceType {
	case "pod":
		return a.k8sClient.GetPodContainerPorts(contextName, namespace, name)
	case "service":
		return a.k8sClient.GetServicePorts(contextName, namespace, name)
	default:
		return nil, fmt.Errorf("select a Pod or Service")
	}
}

// GetAvailablePort finds an available local port
func (a *App) GetAvailablePort(preferred int) int {
	debug.LogPortforward("GetAvailablePort called", map[string]interface{}{"preferred": preferred})
	if a.portForwardManager == nil {
		return 0
	}
	return a.portForwardManager.GetAvailablePort(preferred)
}

// GetRandomAvailablePort gets a random available port avoiding well-known and configured ports
func (a *App) GetRandomAvailablePort() int {
	debug.LogPortforward("GetRandomAvailablePort called", nil)
	if a.portForwardManager == nil {
		return 0
	}
	return a.portForwardManager.GetRandomAvailablePort()
}

// StartAutoStartPortForwards starts port forwards with AutoStart=true for a context
func (a *App) StartAutoStartPortForwards(contextName string) {
	debug.LogPortforward("StartAutoStartPortForwards called", map[string]interface{}{"context": contextName})
	if a.portForwardManager == nil {
		return
	}
	a.portForwardManager.StartAutoStart(contextName)
}

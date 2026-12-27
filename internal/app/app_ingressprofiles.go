package app

import "fmt"

func (a *App) GetIngressForwardCapabilities() IngressForwardCapabilities {
	if err := a.plugins.require(ingressForwardingID, ""); err != nil {
		return IngressForwardCapabilities{Reason: err.Error()}
	}
	if a.ingressProfiles == nil {
		return IngressForwardCapabilities{Reason: "Ingress forwarding is not initialized"}
	}
	return a.ingressProfiles.Capabilities()
}

func (a *App) ListIngressForwardProfiles() []IngressForwardProfile {
	if !a.plugins.isActive(ingressForwardingID) || a.ingressProfiles == nil {
		return []IngressForwardProfile{}
	}
	return a.ingressProfiles.List()
}

func (a *App) SaveIngressForwardProfile(profile IngressForwardProfile) (IngressForwardProfile, error) {
	if err := a.beginIngressChange(""); err != nil {
		return IngressForwardProfile{}, err
	}
	defer a.ingressChanges.RUnlock()
	if a.ingressProfiles == nil {
		return IngressForwardProfile{}, fmt.Errorf("ingress forwarding is not initialized")
	}
	return a.ingressProfiles.Save(profile)
}

func (a *App) StartIngressForwardProfile(id string) error {
	// Native starts reserve their own cancellation state concurrently. Never
	// queue an unregistered start behind a legacy startup: Stop would have no
	// pending session to cancel until the legacy operation completed.
	if !a.ingressStartMu.TryRLock() {
		return fmt.Errorf("legacy ingress startup is in progress; retry after it finishes")
	}
	defer a.ingressStartMu.RUnlock()
	if err := a.beginIngressChange(ingressStart); err != nil {
		return err
	}
	defer a.ingressChanges.RUnlock()
	if a.ingressProfiles == nil {
		return fmt.Errorf("ingress forwarding is not initialized")
	}
	return a.ingressProfiles.Start(id)
}

func (a *App) StopIngressForwardProfile(id string) error {
	if err := a.beginIngressChange(""); err != nil {
		return err
	}
	defer a.ingressChanges.RUnlock()
	if a.ingressProfiles == nil {
		return fmt.Errorf("ingress forwarding is not initialized")
	}
	return a.ingressProfiles.Stop(id)
}

func (a *App) RemoveIngressForwardProfile(id string) error {
	if err := a.beginIngressChange(""); err != nil {
		return err
	}
	defer a.ingressChanges.RUnlock()
	if a.ingressProfiles == nil {
		return fmt.Errorf("ingress forwarding is not initialized")
	}
	return a.ingressProfiles.Remove(id)
}

func (a *App) DiscoverIngressForwardProfile(contextName string) (IngressForwardDiscovery, error) {
	if err := a.plugins.require(ingressForwardingID, ""); err != nil {
		return IngressForwardDiscovery{}, err
	}
	if a.ingressProfiles == nil {
		return IngressForwardDiscovery{}, fmt.Errorf("ingress forwarding is not initialized")
	}
	return a.ingressProfiles.Discover(contextName)
}

func (a *App) CleanupIngressForwardDNS() error {
	if err := a.beginIngressChange(""); err != nil {
		return err
	}
	defer a.ingressChanges.RUnlock()
	if a.ingressProfiles == nil {
		return fmt.Errorf("ingress forwarding is not initialized")
	}
	return a.ingressProfiles.CleanupDNS()
}

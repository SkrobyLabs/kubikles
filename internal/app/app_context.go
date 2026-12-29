package app

import (
	"context"
	"fmt"
	"time"

	"kubikles/pkg/debug"
	"kubikles/pkg/k8s"
)

// =============================================================================
// K8s Context & Connection
// =============================================================================

// GetK8sInitError returns the error message if K8s client failed to initialize.
// Returns empty string if initialization was successful.
func (a *App) GetK8sInitError() string {
	if a.k8sInitError != nil {
		return a.k8sInitError.Error()
	}
	return ""
}

func (a *App) ListContexts() ([]string, error) {
	if a.k8sClient == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.ListContexts()
}

func (a *App) GetCurrentContext() string {
	if a.k8sClient == nil {
		return ""
	}
	return a.k8sClient.GetCurrentContext()
}

func (a *App) SwitchContext(name string) error {
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	if a.inContextWindow(name) {
		return fmt.Errorf("redock %q before switching to it here", name)
	}
	oldContext := a.k8sClient.GetCurrentContext()
	if err := a.k8sClient.SwitchContext(name); err != nil {
		return err
	}
	a.metrics.invalidate()

	// Cancel any pending connection test
	a.CancelConnectionTest()

	// Stop non-KeepAlive port forwards from the departing context
	if a.portForwardManager != nil && !a.inContextWindow(oldContext) {
		debug.LogK8s("SwitchContext: Stopping port forwards for context", map[string]any{"context": oldContext})
		a.portForwardManager.StopAllForContext(oldContext)
	}

	// Discard any buffered events from the old context, then stop all watchers.
	// Order matters: clear coalescer first so the timer can't fire and emit
	// stale events between StopAll and the new context starting.
	if a.eventCoalescer != nil {
		a.eventCoalescer.Clear()
	}
	if a.watcherManager != nil {
		debug.LogK8s("SwitchContext: Stopping all watchers before context switch", nil)
		a.watcherManager.StopAll()
	}
	a.resetStore()

	return nil
}

// TestConnection performs a quick connectivity check to the current cluster.
// timeoutSeconds specifies how long to wait before giving up (recommended: 5-10s).
// Returns nil if reachable, or an error describing the failure.
// Any previous connection test is canceled before starting a new one.
func (a *App) TestConnection(timeoutSeconds int) error {
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}

	if timeoutSeconds <= 0 {
		timeoutSeconds = 5
	}

	// Cancel any previous connection test and store the new cancel func
	a.connTestMutex.Lock()
	if a.connTestCancel != nil {
		a.connTestCancel()
	}
	ctx, cancel := context.WithTimeout(a.lifetime(), time.Duration(timeoutSeconds)*time.Second)
	a.connTestCancel = cancel
	a.connTestMutex.Unlock()

	// Ensure cancel is called when done (idempotent, safe to call multiple times)
	defer cancel()

	return a.k8sClient.TestConnection(ctx)
}

func (a *App) TestContextDraft(name string, req k8s.ContextUpdateRequest) (map[string]string, error) {
	if a.k8sClient == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	return a.k8sClient.TestContextDraft(ctx, name, req), nil
}

func (a *App) GetContextDetails() ([]k8s.ContextDetail, error) {
	if a.k8sClient == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.GetContextDetails()
}

// GetLinkIdentity returns the identity of a context for a Kubikles link:
// digests of the server and the cluster entry name, and the kube-system uid.
// The sender calls it. An empty name is an error.
func (a *App) GetLinkIdentity(contextName string) (k8s.LinkIdentity, error) {
	if a.k8sClient == nil {
		return k8s.LinkIdentity{}, fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.LinkIdentity(contextName)
}

// GetLinkContexts describes every kubeconfig context with digests and flags,
// sorted by name. The receiver of a link calls it.
func (a *App) GetLinkContexts() ([]k8s.LinkContext, error) {
	if a.k8sClient == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.LinkContexts()
}

// ProbeClusterUID returns the kube-system uid of a context, or "". When
// allowExec is false, a context that needs an exec or auth-provider plugin is
// not contacted.
func (a *App) ProbeClusterUID(contextName string, allowExec bool) (string, error) {
	if a.k8sClient == nil {
		return "", fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.ProbeClusterUID(contextName, allowExec)
}

// FindContextByClusterUID looks for a context of the cluster whose
// kube-system namespace has the given uid. It probes only contexts that log
// in without a helper program, and not the contexts in skip. A new call
// cancels the running one.
func (a *App) FindContextByClusterUID(uid string, skip []string) (k8s.ClusterSearchResult, error) {
	if a.k8sClient == nil {
		return k8s.ClusterSearchResult{}, fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.FindContextByClusterUID(uid, skip)
}

// CancelLinkProbes cancels running ProbeClusterUID and
// FindContextByClusterUID calls.
func (a *App) CancelLinkProbes() {
	if a.k8sClient == nil {
		return
	}
	a.k8sClient.CancelLinkProbes()
}

func (a *App) DeleteContext(name string) error {
	if a.inContextWindow(name) {
		return fmt.Errorf("redock %q before removing it", name)
	}
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.DeleteContext(name)
}

func (a *App) RenameContext(oldName, newName string) error {
	if a.inContextWindow(oldName) || a.inContextWindow(newName) {
		return fmt.Errorf("redock the context before renaming it")
	}
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.RenameContext(oldName, newName)
}

func (a *App) GetFullContextDetail(name string) (*k8s.FullContextDetail, error) {
	if a.k8sClient == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.GetFullContextDetail(name)
}

func (a *App) UpdateContextDetail(name string, req k8s.ContextUpdateRequest) error {
	if a.inContextWindow(name) {
		return fmt.Errorf("redock %q before editing its connection", name)
	}
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}

	isActive := name == a.k8sClient.GetCurrentContext()
	if err := a.k8sClient.UpdateContextDetail(name, req); err != nil {
		return err
	}

	if isActive {
		a.metrics.invalidate()
		a.notifyMetricsChanged()
		a.CancelConnectionTest()
		if a.eventCoalescer != nil {
			a.eventCoalescer.Clear()
		}
		if a.watcherManager != nil {
			a.watcherManager.RestartAll()
		}
		a.resyncStore()
	}

	return nil
}

func (a *App) SetExtraKubeconfigPaths(paths []string) {
	if a.k8sClient != nil {
		a.k8sClient.SetExtraKubeconfigPaths(paths)
		debug.LogConfig("Extra kubeconfig paths", map[string]interface{}{"paths": paths})
	}
}

// SelectKubeconfigFile opens a native file dialog for selecting a kubeconfig file.
func (a *App) SelectKubeconfigFile() (string, error) {
	return a.openFile(fileDialogOptions{
		Title: "Select Kubeconfig File",
	})
}

// CancelConnectionTest cancels any in-progress connection test.
func (a *App) CancelConnectionTest() {
	a.connTestMutex.Lock()
	defer a.connTestMutex.Unlock()
	if a.connTestCancel != nil {
		a.connTestCancel()
		a.connTestCancel = nil
	}
}

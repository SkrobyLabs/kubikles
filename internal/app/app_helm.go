package app

import (
	"errors"

	"kubikles/pkg/debug"
	"kubikles/pkg/helm"
)

const helmWriteReleases = "helm.releases.write"

var errHelmWriteDenied = errors.New("Helm release changes are disabled in Settings → Plugins")

var helmPlugin = bundledPlugin{
	id:          "helm",
	name:        "Helm",
	description: "Manage Helm releases, chart sources and OCI registries.",
	permissions: map[string]bool{helmWriteReleases: true},
	switchLive: func(a *App, enabled bool) string {
		if !enabled {
			a.helmClient = nil
			return ""
		}
		client := helm.NewClient()
		if !client.IsAvailable() {
			return "This build needs the helm CLI. Install it on the host and re-enable Helm."
		}
		a.helmClient = client
		return ""
	},
}

// IsHelmAvailable covers both the SDK and the CLI-backed lite build.
func (a *App) IsHelmAvailable() bool {
	return a.currentHelmClient() != nil
}

// Each operation borrows one client. Disabling Helm blocks new calls without
// interrupting an upgrade or uninstall already underway.
func (a *App) currentHelmClient() *helm.Client {
	if a.plugins == nil {
		return nil
	}
	a.plugins.mu.Lock()
	defer a.plugins.mu.Unlock()
	return a.helmClient
}

// Check the permission and borrow the client in the same critical section.
// This covers direct calls through Wails and the server as well as the UI.
func (a *App) helmReleaseWriter() (*helm.Client, error) {
	h := a.plugins
	if h == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if a.helmClient == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	for _, status := range h.statuses {
		if status.ID == helmPlugin.id && status.Active && status.Permissions[helmWriteReleases] {
			return a.helmClient, nil
		}
	}
	return nil, errHelmWriteDenied
}

// =============================================================================
// Helm Release Management
// =============================================================================

// ListHelmReleases returns all Helm releases across the specified namespaces
func (a *App) ListHelmReleases(namespaces []string) ([]helm.Release, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	currentContext := a.GetCurrentContext()
	debug.LogHelm("ListHelmReleases", map[string]interface{}{"context": currentContext, "namespaces": namespaces})
	return client.ListReleases(currentContext, namespaces)
}

// GetHelmRelease returns detailed information about a specific release
func (a *App) GetHelmRelease(namespace, name string) (*helm.ReleaseDetail, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	currentContext := a.GetCurrentContext()
	debug.LogHelm("GetHelmRelease", map[string]interface{}{"context": currentContext, "ns": namespace, "name": name})
	return client.GetRelease(currentContext, namespace, name)
}

// GetHelmReleaseValues returns the user-supplied values for a release
func (a *App) GetHelmReleaseValues(namespace, name string) (map[string]interface{}, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	currentContext := a.GetCurrentContext()
	debug.LogHelm("GetHelmReleaseValues", map[string]interface{}{"context": currentContext, "ns": namespace, "name": name})
	return client.GetReleaseValues(currentContext, namespace, name)
}

// GetHelmReleaseAllValues returns all computed values for a release
func (a *App) GetHelmReleaseAllValues(namespace, name string) (map[string]interface{}, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	currentContext := a.GetCurrentContext()
	debug.LogHelm("GetHelmReleaseAllValues", map[string]interface{}{"context": currentContext, "ns": namespace, "name": name})
	return client.GetReleaseAllValues(currentContext, namespace, name)
}

func (a *App) GetHelmReleaseRevision(namespace, name string, revision int) (*helm.ReleaseDetail, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	if revision <= 0 {
		return nil, errors.New("select a positive release revision")
	}
	return client.GetRevision(a.GetCurrentContext(), namespace, name, revision)
}

func (a *App) GetHelmChartDefaults(opts helm.UpgradeOptions) (map[string]interface{}, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	return client.ChartDefaults(opts)
}

// GetHelmReleaseHistory returns the revision history for a release
func (a *App) GetHelmReleaseHistory(namespace, name string) ([]helm.ReleaseHistory, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	currentContext := a.GetCurrentContext()
	debug.LogHelm("GetHelmReleaseHistory", map[string]interface{}{"context": currentContext, "ns": namespace, "name": name})
	return client.GetReleaseHistory(currentContext, namespace, name)
}

// UninstallHelmRelease removes a Helm release
func (a *App) UninstallHelmRelease(namespace, name string) error {
	client, err := a.helmReleaseWriter()
	if err != nil {
		return err
	}
	currentContext := a.GetCurrentContext()
	debug.LogHelm("UninstallHelmRelease", map[string]interface{}{"context": currentContext, "ns": namespace, "name": name})
	return client.Uninstall(currentContext, namespace, name)
}

// RollbackHelmRelease rolls back a release to a specific revision
func (a *App) RollbackHelmRelease(namespace, name string, revision int) error {
	client, err := a.helmReleaseWriter()
	if err != nil {
		return err
	}
	currentContext := a.GetCurrentContext()
	debug.LogHelm("RollbackHelmRelease", map[string]interface{}{"context": currentContext, "ns": namespace, "name": name, "revision": revision})
	return client.Rollback(currentContext, namespace, name, revision)
}

// GetHelmReleaseResources returns the Kubernetes resources managed by a Helm release
func (a *App) GetHelmReleaseResources(namespace, name string) ([]helm.ResourceReference, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	currentContext := a.GetCurrentContext()
	debug.LogHelm("GetHelmReleaseResources", map[string]interface{}{"context": currentContext, "ns": namespace, "name": name})
	return client.GetReleaseResources(currentContext, namespace, name)
}

// =============================================================================
// Helm Repository Management
// =============================================================================

// ListHelmRepositories returns all configured Helm repositories with priorities
func (a *App) ListHelmRepositories() ([]helm.Repository, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	debug.LogHelm("ListHelmRepositories", nil)
	return client.ListRepositories()
}

// AddHelmRepository adds a new Helm repository
func (a *App) AddHelmRepository(name, url string, priority int) error {
	client := a.currentHelmClient()
	if client == nil {
		return helm.ErrHelmNotAvailable
	}
	debug.LogHelm("AddHelmRepository", map[string]interface{}{"name": name, "url": url, "priority": priority})
	return client.AddRepository(name, url, priority)
}

// RemoveHelmRepository removes a Helm repository
func (a *App) RemoveHelmRepository(name string) error {
	client := a.currentHelmClient()
	if client == nil {
		return helm.ErrHelmNotAvailable
	}
	debug.LogHelm("RemoveHelmRepository", map[string]interface{}{"name": name})
	return client.RemoveRepository(name)
}

// UpdateHelmRepository updates the index for a repository
func (a *App) UpdateHelmRepository(name string) error {
	client := a.currentHelmClient()
	if client == nil {
		return helm.ErrHelmNotAvailable
	}
	debug.LogHelm("UpdateHelmRepository", map[string]interface{}{"name": name})
	return client.UpdateRepository(name)
}

// UpdateAllHelmRepositories updates the index for all repositories
func (a *App) UpdateAllHelmRepositories() error {
	client := a.currentHelmClient()
	if client == nil {
		return helm.ErrHelmNotAvailable
	}
	debug.LogHelm("UpdateAllHelmRepositories", nil)
	return client.UpdateAllRepositories()
}

// SetHelmRepositoryPriority sets the priority for a repository
func (a *App) SetHelmRepositoryPriority(name string, priority int) error {
	client := a.currentHelmClient()
	if client == nil {
		return helm.ErrHelmNotAvailable
	}
	debug.LogHelm("SetHelmRepositoryPriority", map[string]interface{}{"name": name, "priority": priority})
	return client.SetRepositoryPriority(name, priority)
}

// SearchHelmChart searches for a chart across all repositories
func (a *App) SearchHelmChart(chartName string) ([]helm.ChartSource, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	debug.LogHelm("SearchHelmChart", map[string]interface{}{"chartName": chartName})
	return client.SearchChart(chartName)
}

func (a *App) GetHelmCachedCharts(name string) (*helm.ChartIndex, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	return client.CachedCharts(name)
}

func (a *App) PreviewHelmIndex(address string) (*helm.ChartIndex, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	return client.PreviewIndex(address)
}

func (a *App) PreviewOCIRepository(host, path, username, password string) (*helm.ChartIndex, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	return client.PreviewOCI(host, path, username, password)
}

// GetHelmChartVersions returns available versions for a chart from a specific repo
func (a *App) GetHelmChartVersions(repoName, chartName string) ([]helm.ChartVersion, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	debug.LogHelm("GetHelmChartVersions", map[string]interface{}{"repo": repoName, "chart": chartName})
	return client.GetChartVersions(repoName, chartName)
}

// UpgradeHelmRelease upgrades or reinstalls a release
func (a *App) UpgradeHelmRelease(namespace, name string, opts helm.UpgradeOptions) error {
	client, err := a.helmReleaseWriter()
	if err != nil {
		return err
	}
	currentContext := a.GetCurrentContext()
	debug.LogHelm("UpgradeHelmRelease", map[string]interface{}{"context": currentContext, "ns": namespace, "name": name, "repo": opts.RepoName, "chart": opts.ChartName, "version": opts.Version})
	return client.UpgradeRelease(currentContext, namespace, name, opts)
}

// ForceHelmReleaseStatus forces a release to a specific status (e.g., "deployed")
func (a *App) ForceHelmReleaseStatus(namespace, name, status string) error {
	client, err := a.helmReleaseWriter()
	if err != nil {
		return err
	}
	currentContext := a.GetCurrentContext()
	debug.LogHelm("ForceHelmReleaseStatus", map[string]interface{}{"context": currentContext, "ns": namespace, "name": name, "status": status})
	return client.ForceReleaseStatus(currentContext, namespace, name, status)
}

// ListOCIRegistries returns a list of OCI registries with authentication status
func (a *App) ListOCIRegistries() ([]helm.OCIRegistry, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	debug.LogHelm("ListOCIRegistries", nil)
	return client.ListOCIRegistries()
}

// LoginOCIRegistry authenticates to an OCI registry with username/password
func (a *App) LoginOCIRegistry(registry, username, password string) error {
	client := a.currentHelmClient()
	if client == nil {
		return helm.ErrHelmNotAvailable
	}
	debug.LogHelm("LoginOCIRegistry", map[string]interface{}{"registry": registry, "username": username})
	return client.LoginOCIRegistry(registry, username, password)
}

// LoginACRWithAzureCLI logs into an Azure Container Registry using Azure CLI
func (a *App) LoginACRWithAzureCLI(registry string) error {
	client := a.currentHelmClient()
	if client == nil {
		return helm.ErrHelmNotAvailable
	}
	debug.LogHelm("LoginACRWithAzureCLI", map[string]interface{}{"registry": registry})
	return client.LoginACRWithAzureCLI(registry)
}

// LogoutOCIRegistry logs out from an OCI registry
func (a *App) LogoutOCIRegistry(registry string) error {
	client := a.currentHelmClient()
	if client == nil {
		return helm.ErrHelmNotAvailable
	}
	debug.LogHelm("LogoutOCIRegistry", map[string]interface{}{"registry": registry})
	return client.LogoutOCIRegistry(registry)
}

// SetOCIRegistryPriority sets the priority for an OCI registry
func (a *App) SetOCIRegistryPriority(registryURL string, priority int) error {
	client := a.currentHelmClient()
	if client == nil {
		return helm.ErrHelmNotAvailable
	}
	debug.LogHelm("SetOCIRegistryPriority", map[string]interface{}{"registry": registryURL, "priority": priority})
	return client.SetOCIRegistryPriority(registryURL, priority)
}

// RemoveOCIRegistry removes an OCI registry (logout and remove priority)
func (a *App) RemoveOCIRegistry(registry string) error {
	client := a.currentHelmClient()
	if client == nil {
		return helm.ErrHelmNotAvailable
	}
	debug.LogHelm("RemoveOCIRegistry", map[string]interface{}{"registry": registry})
	return client.RemoveOCIRegistry(registry)
}

// ListChartSources returns all available chart sources (HTTP repos + OCI registries)
func (a *App) ListChartSources() ([]helm.ChartSourceInfo, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	debug.LogHelm("ListChartSources", nil)
	return client.ListChartSources()
}

// SearchChartInSource searches for a chart in a specific source
func (a *App) SearchChartInSource(sourceName, chartName string) (*helm.ChartSearchResult, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	debug.LogHelm("SearchChartInSource", map[string]interface{}{"source": sourceName, "chart": chartName})
	return client.SearchChartInSource(sourceName, chartName)
}

// =============================================================================
// Helm Template Preview / Dry-Run / Validation
// =============================================================================

// HelmTemplateRelease renders templates locally without contacting the cluster
func (a *App) HelmTemplateRelease(releaseName, namespace string, opts helm.UpgradeOptions) (*helm.TemplateResult, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	debug.LogHelm("HelmTemplateRelease", map[string]interface{}{"name": releaseName, "ns": namespace, "chart": opts.ChartName, "version": opts.Version})
	return client.TemplateRelease(releaseName, namespace, opts)
}

// HelmDryRunUpgrade performs a server-side dry-run upgrade and returns current vs proposed manifests
func (a *App) HelmDryRunUpgrade(namespace, releaseName string, opts helm.UpgradeOptions) (*helm.DryRunResult, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	currentContext := a.GetCurrentContext()
	debug.LogHelm("HelmDryRunUpgrade", map[string]interface{}{"context": currentContext, "ns": namespace, "name": releaseName, "chart": opts.ChartName, "version": opts.Version})
	return client.DryRunUpgrade(currentContext, namespace, releaseName, opts)
}

// HelmValidateValues validates values against the chart's JSON schema
func (a *App) HelmValidateValues(opts helm.UpgradeOptions) ([]helm.ValidationError, error) {
	client := a.currentHelmClient()
	if client == nil {
		return nil, helm.ErrHelmNotAvailable
	}
	debug.LogHelm("HelmValidateValues", map[string]interface{}{"chart": opts.ChartName, "version": opts.Version})
	return client.ValidateValues(opts)
}

package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"kubikles/pkg/crashlog"
	"kubikles/pkg/server"
)

// Only code shipped with Kubikles may register here. Each feature owns its
// startup and cleanup. The desktop supplies its embedded assets, the server
// supplies nil and cannot start native-only plugins.
type bundledPlugin struct {
	id          string
	name        string
	description string
	desktopOnly bool
	// Only these optional permissions can be changed. Defaults preserve the
	// behavior of features that already shipped with Kubikles.
	permissions map[string]bool
	// Services with startup hooks keep their session and listener lifetime.
	// Other plugins can switch live. A switch runs under the host lock and
	// returns an availability message if it could not activate.
	start      func(*App, fs.FS) pluginHooks
	switchLive func(*App, bool) string
	// Called under the host lock before saving a live disable. Must not block.
	canDisable func(*App) error
}

type pluginHooks struct {
	unavailable string
	disconnect  server.DisconnectListener
	stop        func(context.Context)
}

var scratchPadPlugin = bundledPlugin{
	id: "scratchpad", name: "Scratch Pad",
	description: "Edit notes and format JSON or YAML in a local text editor.",
	permissions: map[string]bool{"storage.draft": true, "clipboard.write": true},
}

func bundledPlugins() []bundledPlugin {
	return []bundledPlugin{
		companionPlugin, aiPlugin, certificatePlugin, helmPlugin,
		podFilesPlugin, ingressForwardingPlugin,
		prometheusPlugin, victoriaMetricsPlugin,
		timelinePlugin, multiLogPlugin, resourceDiffPlugin, rbacPlugin, issueDetectorPlugin, scratchPadPlugin, embeddedBrowserPlugin,
	}
}

// Increment when the Go bridge contract for plugin contributions changes.
const pluginAPIVersion = 1

// PluginStatus separates the saved preference from current availability.
type PluginStatus struct {
	ID                string           `json:"id"`
	Name              string           `json:"name"`
	Description       string           `json:"description"`
	APIVersion        int              `json:"apiVersion"`
	Live              bool             `json:"live"`
	Permissions       map[string]bool  `json:"permissions,omitempty"`
	Active            bool             `json:"active"`
	Enabled           bool             `json:"enabled"`
	ReadOnlyReason    string           `json:"readOnlyReason"`
	UnavailableReason string           `json:"unavailableReason,omitempty"`
	Local             *LocalPluginInfo `json:"local,omitempty"`
}

type pluginPreferences struct {
	Disabled    []string                   `json:"disabled"`
	Permissions map[string]map[string]bool `json:"permissions,omitempty"`
	Local       map[string]localChoice     `json:"local,omitempty"`
	Catalog     map[string]catalogInstall  `json:"catalog,omitempty"`
}

type pluginHost struct {
	path    string
	desktop bool
	hooks   []pluginHooks
	// Additional workspaces share the plugin catalog and live permissions.
	// Only the main application owns the process-lifetime hooks.
	workspaces map[*App]struct{}

	// Process-lifetime hooks stay fixed. The mutex serializes preference
	// commits, switches and access to the current live clients.
	live     map[string]bundledPlugin
	mu       sync.Mutex
	prefs    pluginPreferences
	statuses []PluginStatus
	local    *localRegistry
}

func (a *App) startPlugins(assets fs.FS) {
	dir, err := os.UserConfigDir()
	path := ""
	if err == nil {
		path = filepath.Join(dir, "kubikles", "plugins.json")
	}
	a.plugins = loadPlugins(a, assets, path, os.Getenv("KUBIKLES_DISABLE_PLUGINS"), bundledPlugins())
}

func loadPlugins(a *App, assets fs.FS, path, disabled string, catalog []bundledPlugin) *pluginHost {
	host := &pluginHost{path: path, desktop: assets != nil, live: make(map[string]bundledPlugin)}
	err := host.readPreferences()
	if err != nil {
		// Never silently turn services back on or overwrite a broken file.
		crashlog.LogError("Cannot read plugin preferences: %v", err)
	}
	blocked := make(map[string]bool)
	for _, id := range strings.Split(disabled, ",") {
		blocked[strings.TrimSpace(id)] = true
	}
	for _, p := range catalog {
		if p.desktopOnly && !host.desktop {
			continue
		}
		status := PluginStatus{
			ID: p.id, Name: p.name, Description: p.description,
			APIVersion: pluginAPIVersion, Live: p.start == nil,
			Permissions: maps.Clone(p.permissions),
		}
		for key := range status.Permissions {
			if allowed, set := host.prefs.Permissions[p.id][key]; set {
				status.Permissions[key] = allowed
			}
		}
		if status.Live {
			host.live[p.id] = p
		}
		switch {
		case err != nil:
			status.ReadOnlyReason = "Cannot read plugins.json. Repair the file and restart Kubikles."
		case blocked["all"] || blocked[p.id]:
			status.ReadOnlyReason = "Disabled by KUBIKLES_DISABLE_PLUGINS"
		default:
			status.Enabled = !slices.Contains(host.prefs.Disabled, p.id)
			status.Active = status.Enabled
			if !host.desktop {
				status.ReadOnlyReason = "Managed on the server"
			}
		}
		if status.Live && status.Enabled {
			host.applyLive(a, &status)
		} else if status.Active && p.start != nil {
			hooks := p.start(a, assets)
			if hooks.unavailable != "" {
				status.Active = false
				status.UnavailableReason = hooks.unavailable
			} else {
				host.hooks = append(host.hooks, hooks)
			}
		}
		host.statuses = append(host.statuses, status)
	}
	if host.desktop && path != "" {
		host.local = newLocalRegistry(filepath.Join(filepath.Dir(path), "plugins"), blocked, err, host.statuses)
		host.reloadLocal(a, "")
	}
	return host
}

func (h *pluginHost) applyLive(a *App, status *PluginStatus) {
	if toggle := h.live[status.ID].switchLive; toggle != nil {
		status.UnavailableReason = toggle(a, status.Enabled)
	}
	status.Active = status.Enabled && status.UnavailableReason == ""
}

// The desktop context outlives shutdown. Release live clients and cancel
// their work without changing the preferences for the next launch.
func (h *pluginHost) stopLive(a *App) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.local != nil && h.local.run != nil {
		h.local.run.cancel()
	}
	for i, status := range h.statuses {
		if !status.Live || !status.Active {
			continue
		}
		if toggle := h.live[status.ID].switchLive; toggle != nil {
			toggle(a, false)
		}
		h.statuses[i].Active = false
	}
}

func (h *pluginHost) readPreferences() error {
	if h.path == "" {
		return errors.New("user configuration directory unavailable")
	}
	data, err := os.ReadFile(h.path)
	if errors.Is(err, fs.ErrNotExist) {
		h.prefs.Disabled = []string{}
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, &h.prefs); err != nil {
		return err
	}
	if h.prefs.Disabled == nil {
		return errors.New("expected a disabled array in plugins.json")
	}
	return nil
}

func writePluginPreferences(path string, prefs pluginPreferences) error {
	return writePrivateJSON(path, prefs)
}

func writePrivateJSON(path string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, "."+filepath.Base(path)+"-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, writeErr := f.Write(append(data, '\n'))
	if err := errors.Join(writeErr, f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// require checks activation and any optional permission together, before
// starting an operation. Shared Kubernetes clients stay available to core views.
func (h *pluginHost) require(id, permission string) error {
	if h == nil {
		return errors.New("plugin host not initialized")
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, status := range h.statuses {
		if status.ID != id {
			continue
		}
		if !status.Active {
			return fmt.Errorf("%s plugin is disabled", status.Name)
		}
		if permission != "" && !status.Permissions[permission] {
			return fmt.Errorf("%s permission %q is disabled in Settings → Plugins", status.Name, permission)
		}
		return nil
	}
	return fmt.Errorf("unknown plugin %q", id)
}

func (h *pluginHost) isActive(id string) bool {
	return h.require(id, "") == nil
}

// GetPlugins returns the plugins available in this process. Only desktop
// instances discover local files.
func (a *App) GetPlugins() []PluginStatus {
	a.pluginStartup.Wait()
	h := a.plugins
	if h == nil {
		return nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	statuses := h.snapshot()
	if _, detached := h.workspaces[a]; detached {
		// These contributions control process-wide services or local installs.
		statuses = slices.DeleteFunc(statuses, func(s PluginStatus) bool {
			return s.Local != nil || s.ID == companionPlugin.id || s.ID == ingressForwardingID || s.ID == embeddedBrowserPlugin.id
		})
		for i := range statuses {
			if statuses[i].ReadOnlyReason == "" {
				statuses[i].ReadOnlyReason = "Manage plugins in the main window"
			}
		}
	}
	return statuses
}

func (a *App) attachWorkspace(child *App) {
	h := a.plugins
	child.plugins = h
	h.mu.Lock()
	if h.workspaces == nil {
		h.workspaces = make(map[*App]struct{})
	}
	h.workspaces[child] = struct{}{}
	child.helmClient = a.helmClient
	if a.issueDetector != nil {
		child.startIssueDetector(a.issueDetector.dir, "", nil)
		h.syncLocalPlugins(a)
	}
	h.mu.Unlock()
	// AI tools and their output belong to the requesting Kubernetes client.
	if a.aiManager != nil {
		aiPlugin.start(child, nil)
	}
}

func (a *App) detachWorkspace() {
	h := a.plugins
	h.mu.Lock()
	delete(h.workspaces, a)
	if a.issueDetector != nil {
		a.issueDetector.cancel()
	}
	h.mu.Unlock()
	if a.aiManager != nil {
		a.aiManager.CloseAllSessions()
	}
}

// Called with h.mu held. Never hand out a mutable permission map.
func (h *pluginHost) snapshot() []PluginStatus {
	return clonePluginStatuses(h.statuses)
}

func clonePluginStatuses(statuses []PluginStatus) []PluginStatus {
	result := slices.Clone(statuses)
	for i := range result {
		result[i].Permissions = maps.Clone(result[i].Permissions)
		if result[i].Local != nil {
			info := *result[i].Local
			info.Languages = slices.Clone(info.Languages)
			if info.Git != nil {
				source := *info.Git
				info.Git = &source
			}
			if info.Download != nil {
				source := *info.Download
				info.Download = &source
			}
			result[i].Local = &info
		}
	}
	return result
}

// SetPluginEnabled applies live changes only after persisting the preference.
// Services with startup hooks pick up changes on the next launch.
func (a *App) SetPluginEnabled(id string, enabled bool) ([]PluginStatus, error) {
	return a.changePlugin(id, "", enabled)
}

// SetPluginPermission changes an existing grant without activating the plugin.
func (a *App) SetPluginPermission(id, permission string, allowed bool) ([]PluginStatus, error) {
	if permission == "" {
		return nil, errors.New("a permission name is required")
	}
	return a.changePlugin(id, permission, allowed)
}

func (a *App) changePlugin(id, permission string, value bool) ([]PluginStatus, error) {
	h := a.plugins
	if h == nil || !h.desktop {
		return nil, errors.New("plugin preferences are available only in the desktop application")
	}
	h.mu.Lock()
	notifyMetrics := false
	var updated []*App
	defer func() {
		h.mu.Unlock()
		if notifyMetrics {
			a.notifyMetricsChanged()
		}
		// Frontends fetch a fresh catalog in response. Never hold the host
		// lock while delivering notifications to a webview.
		for _, child := range updated {
			if notifyMetrics {
				child.notifyMetricsChanged()
			}
			child.emitEvent("plugins:changed")
		}
	}()
	for i, status := range h.statuses {
		if status.ID != id {
			continue
		}
		if status.ReadOnlyReason != "" {
			return nil, errors.New(status.ReadOnlyReason)
		}
		if permission == "" {
			status.Enabled = value
		} else {
			if _, known := status.Permissions[permission]; !known {
				return nil, fmt.Errorf("unknown permission %q for plugin %q", permission, id)
			}
			status.Permissions = maps.Clone(status.Permissions)
			status.Permissions[permission] = value
		}
		prefs := h.prefs
		switch {
		case status.Local != nil:
			// A stale file must never prevent disabling a running plugin
			// or revoking an existing permission.
			if value {
				if _, err := h.local.currentBytes(status.Local); err != nil {
					return nil, err
				}
			}
			prefs.Local = maps.Clone(prefs.Local)
			if prefs.Local == nil {
				prefs.Local = make(map[string]localChoice)
			}
			prefs.Local[id] = localChoice{Revision: status.Local.Revision, Enabled: status.Enabled, Permissions: status.Permissions, Git: status.Local.Git, SourceFile: h.prefs.Local[id].SourceFile}
		case permission == "":
			prefs.Disabled = slices.DeleteFunc(slices.Clone(prefs.Disabled), func(key string) bool { return key == id })
			if !value {
				prefs.Disabled = append(prefs.Disabled, id)
			}
		default:
			prefs.Permissions = maps.Clone(prefs.Permissions)
			if prefs.Permissions == nil {
				prefs.Permissions = make(map[string]map[string]bool)
			}
			overrides := map[string]bool{}
			maps.Copy(overrides, prefs.Permissions[id])
			overrides[permission] = value
			prefs.Permissions[id] = overrides
		}
		if status.Live && h.statuses[i].Active && !status.Enabled {
			if check := h.live[id].canDisable; check != nil {
				if err := check(a); err != nil {
					return nil, err
				}
			}
		}
		if err := writePluginPreferences(h.path, prefs); err != nil {
			return nil, fmt.Errorf("save plugin preferences: %w", err)
		}
		h.prefs = prefs
		if status.Live && status.Enabled != h.statuses[i].Enabled {
			h.applyLive(a, &status)
		}
		h.statuses[i] = status
		notifyMetrics = id == prometheusPlugin.id || id == victoriaMetricsPlugin.id
		for child := range h.workspaces {
			child.helmClient = a.helmClient
			if id == issueDetectorPlugin.id && (child.issueDetector != nil) != status.Active {
				issueDetectorPlugin.switchLive(child, status.Active)
			}
			if notifyMetrics {
				child.metrics.invalidate()
			}
			updated = append(updated, child)
		}
		h.syncLocalPlugins(a)
		if notifyMetrics {
			a.metrics.invalidate()
		}
		return h.snapshot(), nil
	}
	return nil, fmt.Errorf("unknown plugin %q", id)
}

package app

import (
	"bytes"
	"errors"
	"fmt"
	"maps"
	"os"
	"strings"

	plugincatalog "kubikles/examples/plugins"
)

func (r *localRegistry) cachedRelease(id string, release LocalPluginRelease) (localPlugin, []byte, error) {
	if !release.valid() {
		return localPlugin{}, nil, errors.New("invalid cached release metadata")
	}
	data, err := r.currentBytes(&LocalPluginInfo{File: release.cacheName(), Revision: release.Revision})
	if err != nil {
		return localPlugin{}, nil, err
	}
	p, err := r.parseRelease(id, release, data)
	return p, data, err
}

// A caller can select an indexed version or the last local rollback target.
// Artifact paths and bytes never come from the UI.
func (h *pluginHost) resolveRelease(id, version string) (LocalPluginRelease, []byte, error) {
	var empty LocalPluginRelease
	installed := h.prefs.Catalog[id]
	if release, ok := h.local.listing(id).release(version); ok && installed.Current.Download == nil {
		data, err := plugincatalog.Files.ReadFile(release.File)
		return release, data, err
	}
	previous := installed.Previous
	if previous != nil && previous.Version == version && installed.Current.sameOrigin(*previous) {
		_, data, err := h.local.cachedRelease(id, *previous)
		return *previous, data, err
	}
	return empty, nil, errors.New("release not found in the catalog or local rollback history")
}

func (v LocalPluginRelease) sameOrigin(other LocalPluginRelease) bool {
	a, b := v.Download, other.Download
	if a == nil || b == nil {
		return a == b
	}
	if a.Repository != "" {
		return strings.EqualFold(a.Repository, b.Repository)
	}
	return a.URL == b.URL
}

func (h *pluginHost) checkReleasePolicy(id string) error {
	r := h.local
	if reason := r.manager.ReadOnlyReason; reason != "" {
		return errors.New(reason)
	}
	if r.blocked[id] || r.blocked[strings.TrimPrefix(id, "local:")] {
		return errors.New("disabled by KUBIKLES_DISABLE_PLUGINS")
	}
	if p, ok := r.plugins[id]; ok && r.isBlocked(p.status) {
		return errors.New("disabled by KUBIKLES_DISABLE_PLUGINS")
	}
	if item := r.listing(id); item != nil && item.ReadOnlyReason != "" {
		return errors.New(item.ReadOnlyReason)
	}
	return nil
}

func (h *pluginHost) checkInstalledRelease(id, revision string) (catalogInstall, error) {
	if err := h.checkReleasePolicy(id); err != nil {
		return catalogInstall{}, err
	}
	installed, ok := h.prefs.Catalog[id]
	if !ok || revision == "" || installed.Current.Revision != revision {
		return catalogInstall{}, errors.New("the installed version changed. Review it again")
	}
	return installed, nil
}

type releaseChange struct {
	release LocalPluginRelease
	status  PluginStatus
	data    []byte
}

// Call under the host lock, both when reviewing and when applying. The current
// revision is empty for a new install, so an install cannot become an update.
func (h *pluginHost) prepareRelease(id, version, currentRevision string) (releaseChange, error) {
	release, data, err := h.resolveRelease(id, version)
	if err != nil {
		return releaseChange{}, err
	}
	return h.prepareChange(id, currentRevision, release, data)
}

func (h *pluginHost) prepareChange(id, currentRevision string, release LocalPluginRelease, data []byte) (releaseChange, error) {
	var change releaseChange
	if err := h.checkReleasePolicy(id); err != nil {
		return change, err
	}
	r := h.local
	current, exists := r.plugins[id]
	installed, managed := h.prefs.Catalog[id]
	if managed || currentRevision != "" {
		if _, err := h.checkInstalledRelease(id, currentRevision); err != nil {
			return change, err
		}
		if installed.Pinned {
			return change, errors.New("unpin the installed version before changing it")
		}
		if !installed.Current.sameOrigin(release) {
			return change, errors.New("a plugin from a different source already uses this ID")
		}
		if !exists || current.status.Local.Version != installed.Current.Version {
			return change, errors.New("the installed copy is unavailable. Remove its record before reinstalling")
		}
		if _, err := r.currentBytes(current.status.Local); err != nil {
			return change, err
		}
	} else if exists {
		return change, errors.New("a manually installed plugin already uses this ID")
	}

	p, err := r.parseRelease(id, release, data)
	if err != nil {
		return change, err
	}
	if r.isBlocked(p.status) {
		return change, errors.New("disabled by KUBIKLES_DISABLE_PLUGINS")
	}
	if managed {
		if installed.Current.Revision == release.Revision {
			return change, errors.New("this release is already installed")
		}
		previous := installed.Previous
		if installed.Current.Version == release.Version || (previous != nil && previous.Version == release.Version && previous.Revision != release.Revision) {
			return change, errors.New("the checksum for this version differs from the saved release")
		}
		if current.status.Local.Kind != p.status.Local.Kind {
			return change, errors.New("the release changes the plugin type")
		}
	}
	return releaseChange{release, p.status, data}, nil
}

func (a *App) PreviewLocalPluginRelease(id, version, currentRevision string) (PluginStatus, error) {
	h, err := a.localHost()
	if err != nil {
		return PluginStatus{}, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	change, err := h.prepareRelease(id, version, currentRevision)
	return change.status, err
}

// Write a new immutable file before changing the active pointer. An interrupted
// write cannot replace the live version. Only exact existing bytes are reused.
func (r *localRegistry) cacheRelease(root *os.Root, change releaseChange) (bool, error) {
	name := change.release.cacheName()
	const flags = os.O_CREATE | os.O_WRONLY | os.O_EXCL
	f, err := root.OpenFile(name, flags, 0600)
	if errors.Is(err, os.ErrExist) {
		if existing, readErr := readLocalFile(root, name); readErr == nil && bytes.Equal(existing, change.data) {
			return false, nil
		}
		// This can only be an inactive copy. Preserve any external edits
		// and stage the exact catalog bytes the operator just reviewed.
		if info, err := root.Lstat(name); err != nil || !info.Mode().IsRegular() {
			return false, fmt.Errorf("cannot restore cached release %s. Check the plugins folder", name)
		}
		if err := r.moveAside(name, "recovered"); err != nil {
			return false, fmt.Errorf("preserve the changed release: %w", err)
		}
		f, err = root.OpenFile(name, flags, 0600)
	}
	if err != nil {
		return false, err
	}
	_, writeErr := f.Write(change.data)
	if err := errors.Join(writeErr, f.Sync(), f.Close()); err != nil {
		root.Remove(name)
		return false, err
	}
	return true, nil
}

func (h *pluginHost) saveCatalogInstall(id string, install *catalogInstall, resetGrants bool) error {
	prefs := h.prefs
	prefs.Catalog = maps.Clone(prefs.Catalog)
	if install == nil {
		delete(prefs.Catalog, id)
	} else {
		if prefs.Catalog == nil {
			prefs.Catalog = make(map[string]catalogInstall)
		}
		prefs.Catalog[id] = *install
	}
	if resetGrants {
		prefs.Local = maps.Clone(prefs.Local)
		delete(prefs.Local, id)
	}
	if err := writePluginPreferences(h.path, prefs); err != nil {
		return fmt.Errorf("save plugin version: %w", err)
	}
	h.prefs = prefs
	return nil
}

// ApplyLocalPluginRelease handles installation, update and rollback. All of
// them start disabled, even a rollback to a previously authorized revision.
func (a *App) ApplyLocalPluginRelease(id, version, revision, currentRevision string) ([]PluginStatus, error) {
	h, err := a.localHost()
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	change, err := h.prepareRelease(id, version, currentRevision)
	if err != nil {
		return nil, err
	}
	if change.release.Revision != revision {
		return nil, errors.New("the selected release changed. Review it again")
	}
	return h.applyRelease(a, id, change)
}

func (h *pluginHost) applyRelease(a *App, id string, change releaseChange) ([]PluginStatus, error) {
	root, err := h.local.open(true)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	previous, replacing := h.prefs.Catalog[id]
	if !replacing {
		if _, _, err := h.local.scan(id, h.prefs.Catalog); err != nil {
			return nil, err
		}
	}
	created, err := h.local.cacheRelease(root, change)
	if err != nil {
		return nil, err
	}
	install := catalogInstall{Current: change.release}
	if replacing {
		install.Previous = &previous.Current
	}
	if err := h.saveCatalogInstall(id, &install, true); err != nil {
		if created {
			root.Remove(change.release.cacheName())
		}
		return nil, err
	}
	h.reloadLocal(a, "")
	if old := previous.Previous; old != nil && old.Revision != change.release.Revision {
		h.dropCache(id, *old)
	}
	return h.snapshot(), nil
}

func (a *App) SetLocalPluginPinned(id, revision string, pinned bool) ([]PluginStatus, error) {
	h, err := a.localHost()
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	install, err := h.checkInstalledRelease(id, revision)
	if err != nil {
		return nil, err
	}
	if _, _, err := h.local.cachedRelease(id, install.Current); err != nil {
		return nil, err
	}
	p, ok := h.local.plugins[id]
	if !ok || p.status.Local.Revision != revision {
		return nil, errors.New("the installation is unavailable. Rescan before changing the pin")
	}
	install.Pinned = pinned
	if err := h.saveCatalogInstall(id, &install, false); err != nil {
		return nil, err
	}
	// The registry and live status share the host-owned metadata. Pinning
	// alone does not rescan imports or interrupt other running plugins.
	p.status.Local.Pinned = pinned
	return h.snapshot(), nil
}

func (h *pluginHost) dropCache(id string, release LocalPluginRelease) {
	if !release.valid() {
		return
	}
	for _, keep := range h.prefs.Catalog {
		if keep.Current.Revision == release.Revision || (keep.Previous != nil && keep.Previous.Revision == release.Revision) {
			return
		}
	}
	r := h.local
	root, err := r.open(false)
	if err != nil {
		return
	}
	defer root.Close()
	name := release.cacheName()
	if _, _, err := r.cachedRelease(id, release); err != nil {
		// Preserve an externally edited copy, but free its cache slot so a
		// fresh install works without manual management of hidden files.
		entry, statErr := root.Lstat(name)
		if statErr == nil && !entry.IsDir() {
			if err := r.moveAside(name, "recovered"); err != nil {
				r.manager.Problems = append(r.manager.Problems, "Could not move the changed copy aside: "+err.Error())
			}
		}
		return
	}
	if err := root.Remove(name); err != nil {
		r.manager.Problems = append(r.manager.Problems, "Could not remove cached release: "+err.Error())
	}
}

func (h *pluginHost) removeRelease(a *App, id, revision string, install catalogInstall) ([]PluginStatus, error) {
	if _, err := h.checkInstalledRelease(id, revision); err != nil {
		return nil, err
	}
	if err := h.saveCatalogInstall(id, nil, true); err != nil {
		return nil, err
	}
	h.reloadLocal(a, id)
	h.dropCache(id, install.Current)
	if install.Previous != nil {
		h.dropCache(id, *install.Previous)
	}
	return h.snapshot(), nil
}

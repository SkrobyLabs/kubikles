package app

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"kubikles/internal/pluginlink"
	"kubikles/pkg/issuedetector"
)

const maxLocalPlugins = 64

// Local choices are separate from the default-on bundled preferences. An
// author cannot opt a user into a new plugin, permission or file revision.
type localChoice struct {
	Revision    string                `json:"revision"`
	Enabled     bool                  `json:"enabled"`
	Permissions map[string]bool       `json:"permissions,omitempty"`
	Git         *LocalPluginGitSource `json:"git,omitempty"`
	SourceFile  string                `json:"sourceFile,omitempty"`
}

type LocalPluginManager struct {
	Folder         string               `json:"folder"`
	Catalog        []LocalPluginListing `json:"catalog"`
	Problems       []string             `json:"problems"`
	ReadOnlyReason string               `json:"readOnlyReason"`
}

// All access is serialized by the plugin host. Discovery never runs in server mode.
type localRegistry struct {
	dir          string
	blocked      map[string]bool
	reserved     map[string]bool
	bundled      int
	plugins      map[string]localPlugin
	manager      LocalPluginManager
	catalog      []LocalPluginListing
	catalogError error
	gitReview    *gitPluginSnapshot
	links        pluginlink.Client
	linkReview   *linkSession
	run          *localPluginRun
}

func newLocalRegistry(dir string, blocked map[string]bool, prefsErr error, bundled []PluginStatus) *localRegistry {
	r := &localRegistry{dir: dir, blocked: blocked, reserved: map[string]bool{}, bundled: len(bundled)}
	for _, p := range bundled {
		r.reserved[p.ID] = true
		r.reserved[strings.ToLower(p.Name)] = true
	}
	if prefsErr != nil {
		r.manager.ReadOnlyReason = "Repair plugins.json and restart Kubikles before managing local plugins."
	} else if blocked["all"] {
		r.manager.ReadOnlyReason = "Disabled by KUBIKLES_DISABLE_PLUGINS"
	}
	r.catalog, r.catalogError = r.loadCatalog()
	return r
}

func (r *localRegistry) open(create bool) (*os.Root, error) {
	if create {
		if err := os.MkdirAll(r.dir, 0700); err != nil {
			return nil, err
		}
	}
	info, err := os.Lstat(r.dir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, errors.New("the plugins folder must be a directory, not a symbolic link")
	}
	return os.OpenRoot(r.dir)
}

func readLocalFile(root *os.Root, name string) ([]byte, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("only regular files are supported")
	}
	if info.Size() > maxLocalPluginBytes {
		return nil, errors.New("file exceeds 64 KiB")
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, maxLocalPluginBytes+1))
}

func (r *localRegistry) currentBytes(info *LocalPluginInfo) ([]byte, error) {
	root, err := r.open(false)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	data, err := readLocalFile(root, info.File)
	if err != nil || fmt.Sprintf("%x", sha256.Sum256(data)) != info.Revision {
		return nil, errors.New("the plugin file changed or was removed. Rescan before making changes")
	}
	return data, nil
}

func (r *localRegistry) parse(name string, data []byte) (localPlugin, error) {
	p, err := parseLocalPlugin(localPluginExtension(name), data)
	if err != nil {
		return p, err
	}
	if r.reserved[strings.ToLower(p.status.Local.ID)] || r.reserved[strings.ToLower(p.status.Name)] {
		return p, errors.New("this ID or name belongs to a bundled plugin")
	}
	return p, nil
}

// Scan one level, reserving a slot and an ID when checking an installation.
// Distinguish a folder failure from one invalid file. The former cannot
// establish that a previously approved file has actually been removed.
func (r *localRegistry) scan(installID string, managed map[string]catalogInstall) (map[string]localPlugin, []string, error) {
	plugins := map[string]localPlugin{}
	problems := []string{}
	count := len(managed)
	if installID != "" {
		count++
	}
	if count > maxLocalPlugins {
		return nil, nil, fmt.Errorf("at most %d plugins are supported", maxLocalPlugins)
	}
	root, err := r.open(false)
	if errors.Is(err, fs.ErrNotExist) {
		return plugins, problems, nil
	}
	if err != nil {
		return nil, nil, err
	}
	defer root.Close()
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return nil, nil, err
	}
	seen := map[string]string{}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || strings.HasPrefix(name, ".") || !slices.Contains([]string{".json", ".yml", ".yaml", ".wasm"}, localPluginExtension(name)) {
			continue
		}
		count++
		if count > maxLocalPlugins {
			return nil, nil, fmt.Errorf("at most %d plugin files are supported. Move extra files out of the plugins folder and rescan", maxLocalPlugins)
		}
		data, err := readLocalFile(root, name)
		var p localPlugin
		if err == nil {
			p, err = r.parse(name, data)
		}
		if err != nil {
			problems = append(problems, fmt.Sprintf("%s — %v", name, err))
			continue
		}
		id := p.status.ID
		if install, exists := managed[id]; exists {
			source := "catalog"
			if install.Current.Download != nil {
				source = "URL"
			}
			problems = append(problems, name+" — this ID already belongs to a "+source+" installation. Move the manual copy out of the plugins folder.")
			continue
		}
		if id == installID {
			return nil, nil, errors.New("this plugin ID already exists on disk. Rescan the plugins folder")
		}
		if first, exists := seen[id]; exists {
			delete(plugins, id)
			problems = append(problems, fmt.Sprintf("%s and %s declare the same ID (%s). Keep one file and rescan.", first, name, p.status.Local.ID))
			continue
		}
		seen[id] = name
		p.status.Local.File = name
		plugins[id] = p
	}
	return plugins, problems, nil
}

// Build a fresh snapshot without touching preferences, running tools or the
// active registry. Installation and reviewed rescans use the same discovery.
type localDiscovery struct {
	plugins  map[string]localPlugin
	statuses []PluginStatus
	choices  map[string]localChoice
	problems []string
	err      error
}

func (h *pluginHost) discoverLocal(removedID string) localDiscovery {
	r := *h.local
	// Reset an explicitly removed ID even if an identical file arrived while
	// Settings was open.
	choices := maps.Clone(h.prefs.Local)
	delete(choices, removedID)
	var err error
	r.plugins, r.manager.Problems, err = r.scan("", h.prefs.Catalog)
	if err != nil {
		r.manager.Problems = []string{err.Error()}
		r.plugins = map[string]localPlugin{}
	}
	// Manual discovery errors must not take unrelated verified tools offline.
	r.loadInstalledReleases(h.prefs.Catalog)
	for id, choice := range choices {
		if _, managed := h.prefs.Catalog[id]; err != nil && !managed {
			continue
		}
		if p, ok := r.plugins[id]; !ok || p.status.Local.Revision != choice.Revision {
			delete(choices, id)
		}
	}
	statuses := make([]PluginStatus, 0, len(r.plugins))
	for _, id := range slices.Sorted(maps.Keys(r.plugins)) {
		status := r.plugins[id].status
		status.ReadOnlyReason = r.manager.ReadOnlyReason
		if r.isBlocked(status) {
			status.ReadOnlyReason = "Disabled by KUBIKLES_DISABLE_PLUGINS"
		}
		choice, ok := choices[id]
		if status.Local.Version == "" {
			status.Local.Git = choice.Git
			status.Local.SourceFile = choice.SourceFile
		}
		if ok && status.ReadOnlyReason == "" {
			status.Enabled = choice.Enabled
			for key := range status.Permissions {
				status.Permissions[key] = choice.Permissions[key]
			}
		}
		status.Active = status.Enabled
		statuses = append(statuses, status)
	}
	return localDiscovery{plugins: r.plugins, statuses: statuses, choices: choices, problems: r.manager.Problems, err: err}
}

func (h *pluginHost) reloadLocal(a *App, removedID string) {
	h.useLocal(a, h.discoverLocal(removedID))
}

func (h *pluginHost) useLocal(a *App, discovered localDiscovery) {
	r := h.local
	r.plugins, r.manager.Problems = discovered.plugins, discovered.problems
	if len(discovered.choices) != len(h.prefs.Local) && r.manager.ReadOnlyReason == "" {
		prefs := h.prefs
		prefs.Local = discovered.choices
		if err := writePluginPreferences(h.path, prefs); err != nil {
			r.manager.Problems = append(r.manager.Problems, "Could not forget previous local permissions: "+err.Error())
		}
		h.prefs = prefs
	}
	h.statuses = append(h.statuses[:r.bundled], discovered.statuses...)
	h.syncLocalPlugins(a)
}

func (r *localRegistry) isBlocked(p PluginStatus) bool {
	return r.blocked[p.ID] || r.blocked[p.Local.ID] || r.blocked[strings.ToLower(p.Local.ID)]
}

func localAvailability(p *PluginStatus, detector bool) {
	p.UnavailableReason = ""
	if p.Enabled {
		switch {
		case p.Local.Kind == "wasm-tool" && !p.Permissions[localRunPermission]:
			p.UnavailableReason = "Allow Run WebAssembly to use this tool."
		case p.Local.Kind == "issue-rule" && !detector:
			p.UnavailableReason = "Enable Issue Detector to run this rule."
		case p.Local.Kind == "issue-rule" && !p.Permissions[localLabelPermission]:
			p.UnavailableReason = "Allow label access to include this rule in scans."
		}
	}
	p.Active = p.Enabled && p.UnavailableReason == ""
}

func (h *pluginHost) syncLocalPlugins(a *App) {
	if h.local == nil {
		return
	}
	var rules []issuedetector.Rule
	var revisions strings.Builder
	run := h.local.run
	authorized := false
	for i := h.local.bundled; i < len(h.statuses); i++ {
		p := &h.statuses[i]
		localAvailability(p, a.issueDetector != nil)
		if !p.Active {
			continue
		}
		switch p.Local.Kind {
		case "wasm-tool":
			if run != nil && p.ID == run.id && p.Local.Revision == run.revision {
				authorized = true
			}
		case "issue-rule":
			rules = append(rules, h.local.plugins[p.ID].rule)
			revisions.WriteString(p.Local.Revision)
		}
	}
	if run != nil && !authorized {
		run.cancel()
	}
	if s := a.issueDetector; s != nil && s.ruleSet != revisions.String() {
		a.startIssueDetector(s.dir, revisions.String(), rules)
	}
	for child := range h.workspaces {
		if s := child.issueDetector; s != nil && s.ruleSet != revisions.String() {
			child.startIssueDetector(s.dir, revisions.String(), rules)
		}
	}
}

// The UI and HTTP adapters also reject these calls outside the desktop.
func (a *App) localHost() (*pluginHost, error) {
	if a.plugins == nil || !a.plugins.desktop || a.plugins.local == nil {
		return nil, errors.New("local plugins require the desktop application and a configuration folder")
	}
	return a.plugins, nil
}

func (a *App) GetLocalPluginManager() (LocalPluginManager, error) {
	h, err := a.localHost()
	if err != nil {
		return LocalPluginManager{}, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	manager := h.local.manager
	manager.Folder = h.local.dir
	manager.Problems = slices.Clone(manager.Problems)
	manager.Catalog = h.catalogListings()
	if h.local.catalogError != nil {
		manager.Problems = append(manager.Problems, "Catalog unavailable. "+h.local.catalogError.Error())
	}
	return manager, nil
}

func (a *App) OpenLocalPluginFolder() error {
	h, err := a.localHost()
	if err != nil {
		return err
	}
	root, err := h.local.open(true)
	if err != nil {
		return err
	}
	root.Close()
	return openConfigFolder(h.local.dir)
}

// LocalPluginScan is a review of the entire folder, including lost or
// restored managed copies. Only locally installed tools participate.
type LocalPluginScan struct {
	Folder      string         `json:"folder"`
	Before      []PluginStatus `json:"before"`
	After       []PluginStatus `json:"after"`
	Problems    []string       `json:"problems"`
	Fingerprint string         `json:"fingerprint"`
}

func (h *pluginHost) reviewRescan(a *App) (LocalPluginScan, localDiscovery, error) {
	d := h.discoverLocal("")
	if d.err != nil {
		return LocalPluginScan{}, d, d.err
	}
	for i := range d.statuses {
		localAvailability(&d.statuses[i], a.issueDetector != nil)
	}
	review := LocalPluginScan{
		Folder:   h.local.dir,
		Before:   clonePluginStatuses(h.statuses[h.local.bundled:]),
		After:    clonePluginStatuses(d.statuses),
		Problems: d.problems,
	}
	// Status includes the exact file digest, activation, grants and policy.
	// Canonical map key order and sorted statuses keep repeat scans stable.
	data, err := json.Marshal(review)
	if err != nil {
		return LocalPluginScan{}, d, err
	}
	review.Fingerprint = fmt.Sprintf("%x", sha256.Sum256(data))
	return review, d, nil
}

func (a *App) PreviewLocalPluginRescan() (LocalPluginScan, error) {
	h, err := a.localHost()
	if err != nil {
		return LocalPluginScan{}, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	review, _, err := h.reviewRescan(a)
	return review, err
}

func (a *App) ApplyLocalPluginRescan(fingerprint string) ([]PluginStatus, error) {
	h, err := a.localHost()
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if reason := h.local.manager.ReadOnlyReason; reason != "" {
		return nil, errors.New(reason)
	}
	review, discovered, err := h.reviewRescan(a)
	if err != nil {
		return nil, err
	}
	if fingerprint != review.Fingerprint {
		return nil, errors.New("the folder or plugin preferences changed. Preview the rescan again")
	}
	// Activate the exact inspected snapshot. Never run discovery a third time.
	h.useLocal(a, discovered)
	return h.snapshot(), nil
}

func (a *App) RescanLocalPlugins() ([]PluginStatus, error) {
	h, err := a.localHost()
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.reloadLocal(a, "")
	return h.snapshot(), nil
}

// Input is the selected file's contents. No bridge caller can supply a path to
// open. Preview and install both use the same validation, including collisions.
func (r *localRegistry) preview(name string, content []byte) (PluginStatus, error) {
	if r.manager.ReadOnlyReason != "" {
		return PluginStatus{}, errors.New(r.manager.ReadOnlyReason)
	}
	p, err := r.parse(name, content)
	if err != nil {
		return PluginStatus{}, err
	}
	status := p.status
	if _, exists := r.plugins[status.ID]; exists {
		return PluginStatus{}, fmt.Errorf("%s is already installed", status.Local.ID)
	}
	if r.isBlocked(status) {
		return PluginStatus{}, errors.New("disabled by KUBIKLES_DISABLE_PLUGINS")
	}
	return status, nil
}

func (a *App) PreviewLocalPlugin(name, content string) (PluginStatus, error) {
	h, err := a.localHost()
	if err != nil {
		return PluginStatus{}, err
	}
	data, err := localBridgeBytes(name, content)
	if err != nil {
		return PluginStatus{}, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.local.preview(name, data)
}

func (a *App) InstallLocalPlugin(name, content string) ([]PluginStatus, error) {
	h, err := a.localHost()
	if err != nil {
		return nil, err
	}
	data, err := localBridgeBytes(name, content)
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.installLocal(a, name, data, nil)
}

// Must hold h.mu. All sources go through the same validation and install
// disabled. Only the host can attach provenance to a reviewed revision.
func (h *pluginHost) installLocal(a *App, name string, content []byte, source *LocalPluginGitSource) ([]PluginStatus, error) {
	r := h.local
	status, err := r.preview(name, content)
	if err != nil {
		return nil, err
	}
	root, err := r.open(true)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	// A file may have been dropped into the directory after the preview.
	if _, exists := h.prefs.Catalog[status.ID]; exists {
		return nil, errors.New("this plugin is managed by the catalog")
	}
	if _, _, err := r.scan(status.ID, h.prefs.Catalog); err != nil {
		return nil, err
	}
	file := status.Local.File
	f, err := root.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return nil, err
	}
	_, writeErr := f.Write(content)
	if err := errors.Join(writeErr, f.Close()); err != nil {
		root.Remove(file)
		return nil, err
	}
	// Record the source independently of the bytes. A previous scan may have
	// failed, so never reuse retained grants when importing an identical file.
	prefs := h.prefs
	prefs.Local = maps.Clone(prefs.Local)
	if prefs.Local == nil {
		prefs.Local = make(map[string]localChoice)
	}
	choice := localChoice{Revision: status.Local.Revision, Git: source}
	if source == nil {
		choice.SourceFile = pluginSourceName(name)
	}
	prefs.Local[status.ID] = choice
	if err := writePluginPreferences(h.path, prefs); err != nil {
		root.Remove(file)
		return nil, err
	}
	h.prefs = prefs
	h.reloadLocal(a, "")
	if installed, ok := r.plugins[status.ID]; !ok || installed.status.Local.Revision != status.Local.Revision {
		root.Remove(file)
		h.reloadLocal(a, "")
		return nil, errors.New("cannot add this file. Resolve conflicts in the plugins folder and rescan")
	}
	return h.snapshot(), nil
}

// Catalog removal clears the version record. Manual removal preserves the
// installed copy under an ignored suffix and leaves the import source alone.
func (a *App) RemoveLocalPlugin(id, revision string) ([]PluginStatus, error) {
	h, err := a.localHost()
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.local
	if installed, ok := h.prefs.Catalog[id]; ok {
		return h.removeRelease(a, id, revision, installed)
	}
	plugin, exists := r.plugins[id]
	if !exists || plugin.status.Local.Revision != revision {
		return nil, errors.New("plugin changed or not found. Rescan before removing it")
	}
	if r.manager.ReadOnlyReason != "" {
		return nil, errors.New(r.manager.ReadOnlyReason)
	}
	if r.isBlocked(plugin.status) {
		return nil, errors.New("disabled by KUBIKLES_DISABLE_PLUGINS")
	}
	info := plugin.status.Local
	if _, err := r.currentBytes(info); err != nil {
		return nil, err
	}
	if err := r.moveAside(info.File, "local-"+strings.ToLower(info.ID)); err != nil {
		return nil, err
	}
	h.reloadLocal(a, id)
	return h.snapshot(), nil
}

func (r *localRegistry) moveAside(name, prefix string) error {
	backup, err := os.CreateTemp(r.dir, prefix+"-*"+localPluginExtension(name)+".removed")
	if err != nil {
		return err
	}
	if err := backup.Close(); err != nil {
		os.Remove(backup.Name())
		return err
	}
	if err := os.Rename(filepath.Join(r.dir, name), backup.Name()); err != nil {
		os.Remove(backup.Name())
		return err
	}
	return nil
}

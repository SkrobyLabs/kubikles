package app

import (
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/blang/semver/v4"
	strictjson "sigs.k8s.io/json"

	plugincatalog "kubikles/examples/plugins"
	"kubikles/internal/pluginlink"
)

// The host, never an imported manifest, supplies release identity. The digest
// covers the whole artifact, including the manifest inside an executable.
type LocalPluginRelease struct {
	Version  string             `json:"version"`
	File     string             `json:"file"`
	Revision string             `json:"revision"`
	Notes    string             `json:"notes"`
	Download *pluginlink.Source `json:"download,omitempty"`
}

type LocalPluginListing struct {
	ID       string               `json:"id"`
	Name     string               `json:"name"`
	Category string               `json:"category"`
	Summary  string               `json:"summary"`
	Releases []LocalPluginRelease `json:"releases"`
	// Derived from the actual release and the current desktop policy.
	Kind            string   `json:"kind"`
	Permissions     []string `json:"permissions"`
	Latest          string   `json:"latest"`
	UpdateVersion   string   `json:"updateVersion,omitempty"`
	ReadOnlyReason  string   `json:"readOnlyReason,omitempty"`
	MissingRevision string   `json:"missingRevision,omitempty"`
}

// A single atomic preferences write switches both the active artifact and
// its rollback target. Neither receipt contains executable bytes or grants.
type catalogInstall struct {
	Current  LocalPluginRelease  `json:"current"`
	Previous *LocalPluginRelease `json:"previous,omitempty"`
	Pinned   bool                `json:"pinned,omitempty"`
}

var releaseDigest = regexp.MustCompile("^[a-f0-9]{64}$")

func pluginSourceName(name string) string {
	name = filepath.Base(strings.ReplaceAll(name, "\\", "/"))
	if !validPluginText(name, 255) || name == "." || name == ".." || name == "/" {
		return ""
	}
	return name
}

func (v LocalPluginRelease) valid() bool {
	if !releaseDigest.MatchString(v.Revision) || !fs.ValidPath(v.File) || strings.Contains(v.File, "\\") || !validPluginText(v.File, 255) ||
		!slices.Contains([]string{".json", ".yaml", ".yml", ".wasm"}, localPluginExtension(v.File)) {
		return false
	}
	if v.Download != nil {
		return pluginSourceName(v.File) == v.File && v.Download.Valid() && v.Version == v.Download.Version(v.Revision)
	}
	version, err := semver.Parse(v.Version)
	return err == nil && len(version.Pre) == 0 && len(version.Build) == 0 &&
		v.Notes != "" && validPluginText(v.Notes, 512)
}

func (v LocalPluginRelease) cacheName() string {
	return ".catalog-" + v.Revision + localPluginExtension(v.File)
}

func newerVersion(a, b string) bool {
	left, e1 := semver.Parse(a)
	right, e2 := semver.Parse(b)
	return e1 == nil && e2 == nil && left.GT(right)
}

func (r *localRegistry) listing(id string) *LocalPluginListing {
	for i := range r.catalog {
		if r.catalog[i].ID == id {
			return &r.catalog[i]
		}
	}
	return nil
}

func (item *LocalPluginListing) release(version string) (LocalPluginRelease, bool) {
	if item != nil {
		for _, release := range item.Releases {
			if release.Version == version {
				return release, true
			}
		}
	}
	return LocalPluginRelease{}, false
}

// This check is shared by index loading, review, installation and startup.
// The renderer and permissions come from the same bytes that will run.
func (r *localRegistry) parseRelease(id string, release LocalPluginRelease, data []byte) (localPlugin, error) {
	if !release.valid() {
		return localPlugin{}, errors.New("invalid release metadata")
	}
	p, err := r.parse(release.File, data)
	if err != nil {
		return localPlugin{}, err
	}
	if p.status.ID != id || p.status.Local.Revision != release.Revision {
		return localPlugin{}, errors.New("plugin identity or SHA-256 does not match the release")
	}
	info := p.status.Local
	info.File = release.cacheName()
	info.Version = release.Version
	info.SourceFile = release.File
	if release.Download != nil {
		source := *release.Download
		info.Download = &source
		return p, nil
	}
	// A retained release is checked against its local receipt. Only an exact
	// match in this build's index can claim current catalog provenance.
	item := r.listing(id)
	if item != nil {
		p.status.Name = item.Name
	}
	published, found := item.release(release.Version)
	if found && (published.Revision != release.Revision || item.Kind != info.Kind) {
		return localPlugin{}, errors.New("the recorded release conflicts with the Kubikles catalog")
	}
	info.Retained = !found
	return p, nil
}

func (r *localRegistry) loadCatalog() ([]LocalPluginListing, error) {
	index, err := plugincatalog.Files.ReadFile("catalog.json")
	if err != nil {
		return nil, err
	}
	var entries []LocalPluginListing
	problems, err := strictjson.UnmarshalStrict(index, &entries)
	if err != nil {
		return nil, err
	}
	if len(problems) != 0 {
		return nil, problems[0]
	}
	ids := make(map[string]bool)
	for i := range entries {
		item := &entries[i]
		if ids[item.ID] || len(item.Releases) == 0 || item.Name == "" || item.Summary == "" || item.Category == "" ||
			!validPluginText(item.Name, 96) || !validPluginText(item.Summary, 512) || !validPluginText(item.Category, 96) ||
			r.reserved[strings.ToLower(item.Name)] {
			return nil, fmt.Errorf("incomplete or duplicate catalog entry %q", item.ID)
		}
		ids[item.ID] = true
		versions, hashes := map[string]bool{}, map[string]bool{}
		slices.SortFunc(item.Releases, func(a, b LocalPluginRelease) int {
			if newerVersion(a.Version, b.Version) {
				return -1
			}
			if newerVersion(b.Version, a.Version) {
				return 1
			}
			return 0
		})
		for j, release := range item.Releases {
			if release.Download != nil || !release.valid() || versions[release.Version] || hashes[release.Revision] {
				return nil, fmt.Errorf("invalid or duplicate release for %s", item.ID)
			}
			versions[release.Version], hashes[release.Revision] = true, true
			data, err := plugincatalog.Files.ReadFile(release.File)
			if err != nil {
				return nil, err
			}
			p, err := r.parseRelease(item.ID, release, data)
			if err != nil {
				return nil, fmt.Errorf("%s %s: %w", item.ID, release.Version, err)
			}
			if j == 0 {
				item.Kind = p.status.Local.Kind
				item.Permissions = slices.Sorted(maps.Keys(p.status.Permissions))
				item.Latest = release.Version
				item.ReadOnlyReason = r.manager.ReadOnlyReason
				if r.isBlocked(p.status) {
					item.ReadOnlyReason = "Disabled by KUBIKLES_DISABLE_PLUGINS"
				}
			} else if item.Kind != p.status.Local.Kind {
				return nil, fmt.Errorf("%s changes contribution type across releases", item.ID)
			}
		}
	}
	return entries, nil
}

func (r *localRegistry) loadInstalledReleases(installs map[string]catalogInstall) {
	for _, id := range slices.Sorted(maps.Keys(installs)) {
		install := installs[id]
		p, _, err := r.cachedRelease(id, install.Current)
		if err != nil {
			name := id
			if item := r.listing(id); item != nil && install.Current.Download == nil {
				name = item.Name
			}
			message := fmt.Sprintf("%s (%s) could not be verified and is inactive. Review recovery options in Updates.", name, install.Current.Version)
			r.manager.Problems = append(r.manager.Problems, message)
			continue
		}
		p.status.Local.Pinned = install.Pinned
		if previous := install.Previous; previous != nil {
			if r.canRestoreRelease(id, install.Current, *previous, p.status.Local.Kind) {
				p.status.Local.PreviousVersion = previous.Version
			} else {
				r.manager.Problems = append(r.manager.Problems, fmt.Sprintf(
					"%s has no usable rollback copy. The current installation is intact.", p.status.Name))
			}
		}
		r.plugins[id] = p
	}
}

// A receipt alone cannot restore a plugin. A published catalog release can
// recover a damaged cache, but downloads and retired versions need local bytes.
func (r *localRegistry) canRestoreRelease(id string, current, previous LocalPluginRelease, kind string) bool {
	if !previous.valid() || !current.sameOrigin(previous) || previous.Version == current.Version || previous.Revision == current.Revision {
		return false
	}
	if previous.Download == nil {
		if published, found := r.listing(id).release(previous.Version); found {
			return published.Revision == previous.Revision
		}
	}
	p, _, err := r.cachedRelease(id, previous)
	return err == nil && p.status.Local.Kind == kind
}

// Keep locally retained versions discoverable even if a later app release
// retires them. Never substitute a different artifact under the same version.
func (h *pluginHost) catalogListings() []LocalPluginListing {
	list := slices.Clone(h.local.catalog)
	for i := range list {
		item := &list[i]
		item.Releases = slices.Clone(item.Releases)
		item.Permissions = slices.Clone(item.Permissions)
	}
	for _, id := range slices.Sorted(maps.Keys(h.prefs.Catalog)) {
		installed := h.prefs.Catalog[id]
		index := slices.IndexFunc(list, func(v LocalPluginListing) bool { return v.ID == id })
		current, ok := h.local.plugins[id]
		if installed.Current.Download != nil {
			// Never offer a bundled example as an update to a URL install
			// with the same plugin ID. Keep a recovery path for a lost copy.
			if index >= 0 {
				list = slices.Delete(list, index, index+1)
			}
			if !ok {
				list = append(list, LocalPluginListing{ID: id, Name: id, Category: "URL installation",
					Summary: "The downloaded copy could not be verified.", MissingRevision: installed.Current.Revision,
					Releases: []LocalPluginRelease{}, ReadOnlyReason: h.local.manager.ReadOnlyReason})
			}
			continue
		}
		if index < 0 {
			retained := LocalPluginListing{ID: id, Name: id, Category: "Retained releases",
				Summary: "Installed from an earlier Kubikles catalog.", ReadOnlyReason: h.local.manager.ReadOnlyReason}
			if ok {
				retained.Name = current.status.Name
				retained.Kind = current.status.Local.Kind
				retained.Permissions = slices.Sorted(maps.Keys(current.status.Permissions))
			}
			list = append(list, retained)
			index = len(list) - 1
		}
		item := &list[index]
		if !ok {
			item.MissingRevision = installed.Current.Revision
		}
		for _, release := range []*LocalPluginRelease{&installed.Current, installed.Previous} {
			if release == nil || release.Download != nil || !release.valid() {
				continue
			}
			if release == installed.Previous && (!ok || current.status.Local.PreviousVersion != release.Version) {
				continue
			}
			if _, found := item.release(release.Version); !found {
				item.Releases = append(item.Releases, *release)
			}
		}
		if ok && newerVersion(item.Latest, installed.Current.Version) {
			item.UpdateVersion = item.Latest
		}
	}
	return list
}

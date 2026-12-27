package app

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func catalogItem(t *testing.T, a *App, id string) LocalPluginListing {
	t.Helper()
	manager, err := a.GetLocalPluginManager()
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range manager.Catalog {
		if item.ID == id {
			return item
		}
	}
	t.Fatalf("missing %s: %+v", id, manager)
	return LocalPluginListing{}
}

func changeRelease(t *testing.T, a *App, id, version, from string) PluginStatus {
	t.Helper()
	p, err := a.PreviewLocalPluginRelease(id, version, from)
	if err != nil {
		t.Fatal(err)
	}
	if p.Local.Version != version || p.Active || p.Enabled || p.Local.Git != nil {
		t.Fatalf("invalid preview: %+v", p)
	}
	if _, err := a.ApplyLocalPluginRelease(id, version, p.Local.Revision, from); err != nil {
		t.Fatal(err)
	}
	s := pluginByID(t, a, id)
	if s.Local.Version != version || s.Local.Revision != p.Local.Revision || s.Active || s.Enabled {
		t.Fatalf("installed a different or active release: %+v", s)
	}
	for _, v := range s.Permissions {
		if v {
			t.Fatal("release inherited a grant")
		}
	}
	return s
}

func TestLocalPluginCatalog(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "untouched")
	a := localTestHost(t, filepath.Join(dir, "plugins.json"), "")
	manager, err := a.GetLocalPluginManager()
	if err != nil || len(manager.Catalog) == 0 || len(manager.Problems) != 0 {
		t.Fatalf("catalog: %+v %v", manager, err)
	}
	for _, item := range manager.Catalog {
		if len(item.Releases) == 0 || item.Latest != item.Releases[0].Version || item.UpdateVersion != "" {
			t.Fatal(item)
		}
		for i, release := range item.Releases {
			if i > 0 && !newerVersion(item.Releases[i-1].Version, release.Version) {
				t.Fatal("releases are not ordered newest first", item)
			}
			p, err := a.PreviewLocalPluginRelease(item.ID, release.Version, "")
			if err != nil || p.Local.Revision != release.Revision || p.Local.Kind != item.Kind || p.Local.SourceFile != release.File ||
				p.Name != item.Name || p.Local.Retained {
				t.Fatal(item, err)
			}
			data := []byte(pluginExample(t, release.File))
			if _, err := a.plugins.local.parseRelease(item.ID, release, append(data, ' ')); err == nil {
				t.Fatal("accepted modified catalog artifact")
			}
			if _, err := a.plugins.local.parseRelease("local:other", release, data); err == nil {
				t.Fatal("accepted a mismatched catalog identity")
			}
		}
		first := item.Releases[0]
		item.Releases[0].File = "../another"
		if len(item.Permissions) != 0 {
			item.Permissions[0] = "arbitrary"
		}
		fresh := catalogItem(t, a, item.ID)
		if first != fresh.Releases[0] || slices.Contains(fresh.Permissions, "arbitrary") {
			t.Fatal("leaked catalog state")
		}
	}
	for _, id := range []string{"local:missing", "scratchpad", "../../notes"} {
		if _, err := a.PreviewLocalPluginRelease(id, "1.0.0", ""); err == nil {
			t.Fatal(id)
		}
	}
	if _, err := a.ApplyLocalPluginRelease("local:incident-notes", "1.0.0", "wrong", ""); err == nil {
		t.Fatal("accepted unreviewed digest")
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("discovery or preview wrote preferences or artifacts")
	}
	if !newerVersion("1.10.0", "1.9.0") || newerVersion("1.0.09", "1.0.1") {
		t.Fatal("release comparison")
	}
}

func TestLocalPluginCatalogVersionLifecycle(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	const id = "local:incident-notes"
	a := localTestHost(t, path, "")
	s := changeRelease(t, a, id, "1.0.0", "")
	old := s.Local.Revision
	item := catalogItem(t, a, id)
	if len(s.Permissions) != 1 || item.UpdateVersion != item.Latest {
		t.Fatal(s)
	}
	if _, err := a.SetPluginPermission(id, "storage.draft", true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginEnabled(id, true); err != nil {
		t.Fatal(err)
	}
	preview, err := a.PreviewLocalPluginRelease(id, "1.1.0", old)
	if err != nil || len(preview.Permissions) != 2 {
		t.Fatal(err, preview)
	}
	if _, err := a.SetLocalPluginPinned(id, old, true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.RescanLocalPlugins(); err != nil {
		t.Fatal(err)
	}
	a = localTestHost(t, path, "")
	s = pluginByID(t, a, id)
	if !s.Local.Pinned || !s.Permissions["storage.draft"] || !s.Active {
		t.Fatal(s)
	}
	if _, err := a.PreviewLocalPluginRelease(id, "1.1.0", old); err == nil {
		t.Fatal("preview bypassed pin")
	}
	if _, err := a.ApplyLocalPluginRelease(id, "1.1.0", preview.Local.Revision, old); err == nil {
		t.Fatal("review from before pin applied")
	}
	if _, err := a.SetLocalPluginPinned(id, old, false); err != nil {
		t.Fatal(err)
	}
	s = changeRelease(t, a, id, "1.1.0", old)
	if s.Local.PreviousVersion != "1.0.0" || len(s.Permissions) != 2 ||
		(catalogItem(t, a, id).UpdateVersion != "") != newerVersion(item.Latest, s.Local.Version) {
		t.Fatal(s)
	}
	if _, err := a.SetLocalPluginPinned(id, old, true); err == nil {
		t.Fatal("pinned stale version")
	}
	if _, err := a.ApplyLocalPluginRelease(id, "1.0.0", old, old); err == nil {
		t.Fatal("replayed stale review")
	}
	if _, err := a.SetPluginPermission(id, "clipboard.write", true); err != nil {
		t.Fatal(err)
	}
	a = localTestHost(t, path, "")
	// A release removed from the shipped index still has a checked rollback copy.
	listing := a.plugins.local.listing(id)
	listing.Releases = slices.DeleteFunc(listing.Releases, func(v LocalPluginRelease) bool { return v.Revision == old })
	if len(catalogItem(t, a, id).Releases) != len(item.Releases) {
		t.Fatal("lost rollback target")
	}
	back := changeRelease(t, a, id, "1.0.0", s.Local.Revision)
	if back.Local.Revision != old || back.Local.PreviousVersion != "1.1.0" || len(back.Permissions) != 1 || !back.Local.Retained {
		t.Fatal(back)
	}
	if _, err := a.SetPluginPermission(id, "clipboard.write", true); err == nil {
		t.Fatal("granted removed permission")
	}
	if _, err := a.RemoveLocalPlugin(id, s.Local.Revision); err == nil {
		t.Fatal("stale remove")
	}
	if _, err := a.RemoveLocalPlugin(id, old); err != nil {
		t.Fatal(err)
	}
	if list := localTestHost(t, path, "").GetPlugins(); len(list) != 1 {
		t.Fatal(list)
	}
	if files, err := os.ReadDir(a.plugins.local.dir); err != nil || len(files) != 0 {
		t.Fatalf("orphaned files %v: %v", files, err)
	}
}

func TestLocalPluginCatalogWasmRollback(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	const id = "local:resource-name"
	a := localTestHost(t, path, "")
	var revision string
	for _, test := range []struct{ version, output string }{
		{"1.0.0", "checkoutworker"}, {"1.1.0", "checkout-worker"}, {"1.0.0", "checkoutworker"},
	} {
		s := changeRelease(t, a, id, test.version, revision)
		revision = s.Local.Revision
		if _, err := a.SetPluginEnabled(id, true); err != nil {
			t.Fatal(err)
		}
		if _, err := a.RunLocalPlugin(id, revision, "checkoutWorker"); err == nil {
			t.Fatal("executed without a fresh grant")
		}
		if _, err := a.SetPluginPermission(id, localRunPermission, true); err != nil {
			t.Fatal(err)
		}
		a = localTestHost(t, path, "")
		got, err := a.RunLocalPlugin(id, revision, "checkoutWorker")
		if err != nil || got != test.output {
			t.Fatalf("%s returned %q %v", test.version, got, err)
		}
		t.Logf("%s %s returned %q", test.version, revision, got)
	}
}

func TestLocalPluginReleaseFailurePreservesActiveVersion(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "plugins.json")
	a := localTestHost(t, path, "")
	const id = "local:incident-notes"
	s := changeRelease(t, a, id, "1.0.0", "")
	if _, err := a.SetPluginEnabled(id, true); err != nil {
		t.Fatal(err)
	}
	candidate := catalogItem(t, a, id).Releases[0]
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	a.plugins.path = dir // a directory cannot be replaced with the preferences file
	if _, err := a.SetLocalPluginPinned(id, s.Local.Revision, true); err == nil || pluginByID(t, a, id).Local.Pinned {
		t.Fatal("failed preference write changed the pin")
	}
	if _, err := a.ApplyLocalPluginRelease(id, candidate.Version, candidate.Revision, s.Local.Revision); err == nil {
		t.Fatal("expected failed preference commit")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("changed preferences after failed update")
	}
	if _, err := os.Stat(filepath.Join(a.plugins.local.dir, candidate.cacheName())); !os.IsNotExist(err) {
		t.Fatal("failed update left new cache")
	}
	for _, host := range []*App{a, localTestHost(t, path, "")} {
		current := pluginByID(t, host, id)
		if current.Local.Version != "1.0.0" || !current.Active {
			t.Fatal(current)
		}
	}
}

func TestLocalPluginCatalogRepair(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	const id = "local:incident-notes"
	a := localTestHost(t, path, "")
	s := changeRelease(t, a, id, "1.1.0", "")
	if _, err := a.SetPluginPermission(id, "storage.draft", true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginEnabled(id, true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetLocalPluginPinned(id, s.Local.Revision, true); err != nil {
		t.Fatal(err)
	}
	dir := a.plugins.local.dir
	if err := os.WriteFile(filepath.Join(dir, s.Local.File), []byte("local edits"), 0600); err != nil {
		t.Fatal(err)
	}
	a = localTestHost(t, path, "")
	if got := a.GetPlugins(); len(got) != 1 || catalogItem(t, a, id).MissingRevision != s.Local.Revision {
		t.Fatal("failed verification did not isolate a changed release", got)
	}
	if _, err := a.RemoveLocalPlugin(id, s.Local.Revision); err != nil {
		t.Fatal(err)
	}
	files, err := filepath.Glob(filepath.Join(dir, "recovered-*.json.removed"))
	if err != nil || len(files) != 1 {
		t.Fatal("expected changed bytes to be preserved for inspection", files, err)
	}
	if data, err := os.ReadFile(files[0]); err != nil || string(data) != "local edits" {
		t.Fatal("lost changed file", err)
	}
	repaired := changeRelease(t, a, id, "1.1.0", "")
	if repaired.Local.Pinned || repaired.Local.Retained || repaired.Local.Revision != s.Local.Revision {
		t.Fatal(repaired)
	}
}

func TestLocalPluginCatalogIsolationFromManualImports(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	const id = "local:incident-notes"
	a := localTestHost(t, path, "")
	s := changeRelease(t, a, id, "1.0.0", "")
	dir := a.plugins.local.dir
	if err := os.WriteFile(filepath.Join(dir, "ownership.yaml"), []byte(pluginExample(t, "team-ownership.yaml")), 0600); err != nil {
		t.Fatal(err)
	}
	list, err := a.SetLocalPluginPinned(id, s.Local.Revision, true)
	if err != nil || len(list) != 2 || !list[1].Local.Pinned {
		t.Fatal("pinning caused an implicit manual rescan", list, err)
	}
	for i := 0; i < maxLocalPlugins; i++ {
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("%d.json", i)), []byte("{}"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	list, err = a.RescanLocalPlugins()
	if err != nil || len(list) != 2 || list[1].ID != id || !list[1].Local.Pinned || catalogItem(t, a, id).MissingRevision != "" {
		t.Fatal("a manual scan failure made a catalog tool unavailable", list, err)
	}
	if _, err := a.SetLocalPluginPinned(id, s.Local.Revision, false); err != nil {
		t.Fatal(err)
	}
	changeRelease(t, a, id, "1.1.0", s.Local.Revision)
}

func TestLocalPluginCatalogRestoresPreviousBytesFromIndex(t *testing.T) {
	a := localTestHost(t, filepath.Join(t.TempDir(), "plugins.json"), "")
	const id = "local:resource-name"
	first := changeRelease(t, a, id, "1.0.0", "")
	next := changeRelease(t, a, id, "1.1.0", first.Local.Revision)
	dir := a.plugins.local.dir
	if err := os.WriteFile(filepath.Join(dir, first.Local.File), []byte("changed backup"), 0600); err != nil {
		t.Fatal(err)
	}
	restored := changeRelease(t, a, id, "1.0.0", next.Local.Revision)
	if restored.Local.Revision != first.Local.Revision || restored.Local.Retained {
		t.Fatal("rollback did not use the published bytes", restored)
	}
	files, err := filepath.Glob(filepath.Join(dir, "recovered-*.wasm.removed"))
	if err != nil || len(files) != 1 {
		t.Fatal("lost the altered copy", files, err)
	}
	if data, err := os.ReadFile(files[0]); err != nil || string(data) != "changed backup" {
		t.Fatal("expected original edits", err)
	}
}

func TestLocalPluginCatalogRetiredAndConflictingReleases(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	const id = "local:resource-name"
	a := localTestHost(t, path, "")
	one := changeRelease(t, a, id, "1.0.0", "")
	two := changeRelease(t, a, id, "1.1.0", one.Local.Revision)
	catalog := a.plugins.local.catalog
	a.plugins.local.catalog = nil
	if _, err := a.RescanLocalPlugins(); err != nil {
		t.Fatal(err)
	}
	item := catalogItem(t, a, id)
	if item.Latest != "" || item.Kind != "wasm-tool" || !slices.Equal(item.Permissions, []string{localRunPermission}) ||
		!pluginByID(t, a, id).Local.Retained || len(item.Releases) != 2 {
		t.Fatal(item)
	}
	changeRelease(t, a, id, "1.0.0", two.Local.Revision)
	a.plugins.local.catalog = catalog
	// The same version number must never vouch for different bytes.
	listing := a.plugins.local.listing(id)
	index := slices.IndexFunc(listing.Releases, func(v LocalPluginRelease) bool { return v.Version == "1.0.0" })
	listing.Releases[index].Revision = strings.Repeat("0", 64)
	if list, err := a.RescanLocalPlugins(); err != nil || len(list) != 1 || catalogItem(t, a, id).MissingRevision != one.Local.Revision {
		t.Fatal("trusted a conflicting version", list, err)
	}
}

func TestLocalPluginReleaseOwnershipAndPolicy(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	a := localTestHost(t, path, "")
	const id = "local:usr-team-001"
	s := changeRelease(t, a, id, "1.0.0", "")
	next := catalogItem(t, a, id).Releases[0]
	for _, block := range []string{"all", "USR-TEAM-001", id, "usr-team-001"} {
		b := localTestHost(t, path, block)
		if _, err := b.SetLocalPluginPinned(id, s.Local.Revision, true); err == nil {
			t.Fatal(block)
		}
		if _, err := b.RemoveLocalPlugin(id, s.Local.Revision); err == nil {
			t.Fatal(block)
		}
		if _, err := b.ApplyLocalPluginRelease(id, next.Version, next.Revision, s.Local.Revision); err == nil {
			t.Fatal(block)
		}
	}
	file := filepath.Join(a.plugins.local.dir, "rule.yaml")
	if err := os.WriteFile(file, []byte(pluginExample(t, "team-ownership.yaml")), 0600); err != nil {
		t.Fatal(err)
	}
	list, err := a.RescanLocalPlugins()
	if err != nil || len(list) != 2 || list[1].Local.Version != "1.0.0" {
		t.Fatal(list, err)
	}
	manager, _ := a.GetLocalPluginManager()
	if !slices.ContainsFunc(manager.Problems, func(s string) bool { return strings.Contains(s, "catalog installation") }) {
		t.Fatal(manager.Problems)
	}
	if err := os.WriteFile(filepath.Join(a.plugins.local.dir, s.Local.File), []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ApplyLocalPluginRelease(id, next.Version, next.Revision, s.Local.Revision); err == nil {
		t.Fatal("overwrote an externally changed version")
	}
	list, err = a.RescanLocalPlugins()
	if err != nil || len(list) != 1 || catalogItem(t, a, id).MissingRevision != s.Local.Revision {
		t.Fatal("loaded corrupt version or manual duplicate", list, err)
	}
	if _, err := a.RemoveLocalPlugin(id, s.Local.Revision); err != nil {
		t.Fatal(err)
	}
	if got := pluginByID(t, a, id); got.Local.Version != "" || got.Enabled {
		t.Fatal("manual copy became managed or active", got)
	}
	if _, err := a.ApplyLocalPluginRelease(id, next.Version, next.Revision, ""); err == nil {
		t.Fatal("overwrote manual copy")
	}
}

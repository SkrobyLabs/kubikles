package app

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

func pluginExample(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "examples", "plugins", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func localTestHost(t *testing.T, path, blocked string) *App {
	t.Helper()
	a := &App{ctx: context.Background()}
	a.plugins = loadPlugins(a, fstest.MapFS{}, path, blocked, []bundledPlugin{scratchPadPlugin})
	return a
}

func pluginByID(t *testing.T, a *App, id string) PluginStatus {
	t.Helper()
	for _, s := range a.GetPlugins() {
		if s.ID == id {
			return s
		}
	}
	t.Fatalf("missing %s", id)
	return PluginStatus{}
}

func TestLocalPluginLifecycle(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config", "plugins.json")
	data := pluginExample(t, "incident-notes.json")
	a := localTestHost(t, path, "")
	const id = "local:incident-notes"
	p, err := a.PreviewLocalPlugin("../../outside.json", data)
	if err != nil || p.Name != "Incident Notes" || p.Local.File != "local-incident-notes.json" || p.ID != id ||
		p.Active || p.Enabled || p.Permissions["storage.draft"] || len(p.Permissions) != 1 {
		t.Fatalf("%+v %v", p, err)
	}
	if _, err := os.Stat(filepath.Dir(path)); !os.IsNotExist(err) {
		t.Fatal("preview wrote files")
	}
	list, err := a.InstallLocalPlugin("../../outside.json", data)
	if err != nil || len(list) != 2 || list[1].Active {
		t.Fatal(list, err)
	}
	list[1].Local.Languages[0] = "go"
	list[1].Local.File = "other"
	list[1].Permissions["storage.draft"] = true
	if actual := pluginByID(t, a, id); actual.Local.Languages[0] != "yaml" || actual.Local.File != p.Local.File || actual.Permissions["storage.draft"] {
		t.Fatal("mutable snapshot")
	}
	if _, err := a.InstallLocalPlugin("duplicate.json", data); err == nil {
		t.Error("duplicate install accepted")
	}
	for _, key := range []string{"clipboard.write", "", localLabelPermission} {
		if _, err := a.SetPluginPermission(id, key, true); err == nil {
			t.Errorf("undeclared permission %q", key)
		}
	}
	if _, err := a.SetPluginPermission(id, "storage.draft", true); err != nil {
		t.Fatal(err)
	}
	if pluginByID(t, a, id).Active {
		t.Error("grant activated plugin")
	}
	if _, err := a.SetPluginEnabled(id, true); err != nil {
		t.Fatal(err)
	}
	a = localTestHost(t, path, "")
	if actual := pluginByID(t, a, id); !actual.Active || !actual.Permissions["storage.draft"] {
		t.Fatalf("missing saved choice %+v", actual)
	}
	if _, err := a.RemoveLocalPlugin("scratchpad", p.Local.Revision); err == nil {
		t.Error("removed bundled plugin")
	}
	if _, err := a.RemoveLocalPlugin(id, "stale"); err == nil {
		t.Error("stale removal accepted")
	}
	if _, err := a.RemoveLocalPlugin(id, p.Local.Revision); err != nil {
		t.Fatal(err)
	}
	if len(a.GetPlugins()) != 1 {
		t.Fatal("removed plugin remains")
	}
	files, err := os.ReadDir(a.plugins.local.dir)
	if err != nil || len(files) != 1 || !strings.HasSuffix(files[0].Name(), ".removed") {
		t.Fatal(files, err)
	}
	saved, err := os.ReadFile(filepath.Join(a.plugins.local.dir, files[0].Name()))
	if err != nil || string(saved) != data {
		t.Fatal("recovery copy changed")
	}
	if _, err := a.InstallLocalPlugin("again.json", data); err != nil {
		t.Fatal(err)
	}
	if actual := pluginByID(t, a, id); actual.Active || actual.Permissions["storage.draft"] {
		t.Fatal("reinstallation inherited authorization")
	}
}

func TestLocalPluginRescanAndPolicy(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "plugins.json")
	dir := filepath.Join(root, "plugins")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "my-notes.json")
	const id = "local:incident-notes"
	data := pluginExample(t, "incident-notes.json")
	write := func(name, contents string) {
		t.Helper()
		if err := os.WriteFile(name, []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}
	a := localTestHost(t, path, "")
	write(file, data)
	write(filepath.Join(dir, "invalid.json"), "{")
	if err := os.Symlink(file, filepath.Join(dir, "link.json")); err != nil {
		t.Log(err)
	}
	list, err := a.RescanLocalPlugins()
	manager, _ := a.GetLocalPluginManager()
	if err != nil || len(list) != 2 || len(manager.Problems) == 0 {
		t.Fatal(list, manager, err)
	}
	if _, err := a.SetPluginEnabled(id, true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginPermission(id, "storage.draft", true); err != nil {
		t.Fatal(err)
	}
	for _, blocked := range []string{"all", "incident-notes", id} {
		b := localTestHost(t, path, blocked)
		if s := pluginByID(t, b, id); s.Active || s.ReadOnlyReason == "" {
			t.Errorf("policy ignored %+v", s)
		}
		if _, err := b.SetPluginEnabled(id, true); err == nil {
			t.Error("overrode startup policy")
		}
	}
	if !pluginByID(t, localTestHost(t, path, ""), id).Active {
		t.Fatal("policy overwrote user preferences")
	}
	rev := list[1].Local.Revision
	write(file, strings.Replace(data, `"yaml"`, `"json"`, 1))
	if _, err := a.RemoveLocalPlugin(id, rev); err == nil {
		t.Fatal("removed changed file")
	}
	if _, err := a.SetPluginPermission(id, "storage.draft", true); err == nil {
		t.Fatal("granted access to changed file")
	}
	if _, err := a.SetPluginEnabled(id, false); err != nil || pluginByID(t, a, id).Active {
		t.Fatal("could not deactivate stale plugin", err)
	}
	if _, err := a.RescanLocalPlugins(); err != nil {
		t.Fatal(err)
	}
	if s := pluginByID(t, a, id); s.Active || s.Permissions["storage.draft"] || s.Local.Revision == rev {
		t.Fatal("changed file retained grants")
	}
	write(filepath.Join(dir, "duplicate.json"), data)
	list, err = a.RescanLocalPlugins()
	manager, _ = a.GetLocalPluginManager()
	if err != nil || len(list) != 1 || !strings.Contains(strings.Join(manager.Problems, " "), "same ID") {
		t.Fatal("duplicate took ownership")
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	list, err = a.RescanLocalPlugins()
	if err != nil || len(list) != 2 || list[1].Enabled || list[1].Permissions["storage.draft"] {
		t.Fatal(list, err)
	}
}

func TestLocalPluginRemovalDoesNotAuthorizeASecondCopy(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	a := localTestHost(t, path, "")
	data := pluginExample(t, "incident-notes.json")
	list, err := a.InstallLocalPlugin("notes.json", data)
	if err != nil {
		t.Fatal(err)
	}
	p := list[1]
	if _, err := a.SetPluginPermission(p.ID, "storage.draft", true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginEnabled(p.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(a.plugins.local.dir, "copy.json"), []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.RemoveLocalPlugin(p.ID, p.Local.Revision); err != nil {
		t.Fatal(err)
	}
	for _, host := range []*App{a, localTestHost(t, path, "")} {
		other := pluginByID(t, host, p.ID)
		if other.Local.File != "copy.json" || other.Enabled || other.Permissions["storage.draft"] {
			t.Fatalf("duplicate inherited approval: %+v", other)
		}
	}
}

func TestLocalPluginManifestBoundaries(t *testing.T) {
	data := pluginExample(t, "incident-notes.json")
	rule := pluginExample(t, "team-ownership.yaml")
	a := localTestHost(t, filepath.Join(t.TempDir(), "plugins.json"), "")
	for _, invalid := range []string{
		strings.Repeat(" ", maxLocalPluginBytes) + data,
		strings.Replace(data, `"id":`, `"id":"duplicate","id":`, 1),
		strings.Replace(data, `"id":`, `"module":"code.js","id":`, 1),
		strings.Replace(data, "incident-notes", "../outside", 1),
		strings.Replace(data, "incident-notes", "scratchpad", 1),
		strings.Replace(data, "text-editor", "editor-action", 1),
		strings.Replace(data, "storage.draft", "helm.releases.write", 1),
		strings.Replace(data, "plaintext", "yaml", 1),
		strings.Replace(data, `"min": 1`, `"min": 2`, 1),
	} {
		if _, err := a.InstallLocalPlugin("test.json", invalid); err == nil {
			t.Fatal("unsafe editor accepted")
		}
	}
	for _, invalid := range []string{
		rule + "\n---\n" + rule,
		rule + "\nmodule: example.js\n",
		strings.ReplaceAll(rule, "deployments", "secrets"),
		strings.Replace(rule, ".metadata.labels.team", ".spec.template", 1),
		strings.Replace(rule, ".metadata.labels.team", ".metadata.labels.*", 1),
		strings.Replace(rule, "fieldNotEmpty", "fieldMatch", 1),
		strings.Replace(rule, "  - deployments", "  - deployments\n  - secrets", 1),
	} {
		if _, err := a.InstallLocalPlugin("test.yaml", invalid); err == nil {
			t.Fatalf("unsafe rule accepted: %s", invalid)
		}
	}
	if len(a.GetPlugins()) != 1 {
		t.Fatal("invalid file affected other plugins")
	}
}

func TestLocalPluginFolderLimitAndStalePreview(t *testing.T) {
	root := t.TempDir()
	a := localTestHost(t, filepath.Join(root, "plugins.json"), "")
	dir := a.plugins.local.dir
	notes := pluginExample(t, "incident-notes.json")
	other := pluginExample(t, "team-ownership.yaml")
	const id = "local:incident-notes"
	if _, err := a.InstallLocalPlugin("notes.json", notes); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginEnabled(id, true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.PreviewLocalPlugin("other.yaml", other); err != nil {
		t.Fatal(err)
	}
	write := func(name, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("added-after-preview.yaml", other)
	if _, err := a.InstallLocalPlugin("other.yaml", other); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatal("installed despite a concurrent drop-in", err)
	}
	for i := 2; i < maxLocalPlugins; i++ {
		write(fmt.Sprintf("bad-%d.json", i), "{")
	}
	if _, err := a.InstallLocalPlugin("new.json", strings.ReplaceAll(notes, "incident-notes", "new")); err == nil {
		t.Fatal("invalid files not counted toward folder limit")
	}
	write("extra.json", "{")
	list, err := a.RescanLocalPlugins()
	manager, _ := a.GetLocalPluginManager()
	if err != nil || len(list) != 1 || len(manager.Problems) != 1 || !strings.Contains(manager.Problems[0], "at most") {
		t.Fatal("expected all local plugins to stay off during a folder failure", err, manager)
	}
	if err := os.Remove(filepath.Join(dir, "extra.json")); err != nil {
		t.Fatal(err)
	}
	if _, err := a.RescanLocalPlugins(); err != nil || !pluginByID(t, a, id).Active {
		t.Fatal("transient folder failure erased the unchanged plugin's preference", err)
	}
	if pluginByID(t, a, "local:usr-team-001").Enabled {
		t.Fatal("unreviewed drop-in activated")
	}
}

func TestLocalPluginRuleActivationAndRevocation(t *testing.T) {
	a := newIssueDetectorApp(t)
	data := pluginExample(t, "team-ownership.yaml")
	list, err := a.InstallLocalPlugin("ownership.yml", data)
	if err != nil {
		t.Fatal(err)
	}
	s := list[1]
	if s.Local.Kind != "issue-rule" || s.Local.Field != ".metadata.labels.team" || s.Permissions[localLabelPermission] {
		t.Fatalf("%+v", s)
	}
	hasRule := func() bool {
		for _, r := range a.ListIssueRules() {
			if r.ID == s.ID {
				return !r.IsBuiltin && slices.Equal(r.Requires, []string{"deployments"})
			}
		}
		return false
	}
	if _, err := a.SetPluginEnabled(s.ID, true); err != nil {
		t.Fatal(err)
	}
	if hasRule() || pluginByID(t, a, s.ID).Active {
		t.Fatal("rule ran without grant")
	}
	if _, err := a.SetPluginPermission(s.ID, localLabelPermission, true); err != nil {
		t.Fatal(err)
	}
	a.ReloadIssueRules()
	if !hasRule() || !pluginByID(t, a, s.ID).Active {
		t.Fatal("missing rule after grant and reload")
	}
	first := a.currentIssueDetector()
	if _, err := a.RescanLocalPlugins(); err != nil || a.currentIssueDetector() != first {
		t.Fatal("unchanged rescan restarted session")
	}
	if _, err := a.SetPluginPermission(s.ID, localLabelPermission, false); err != nil {
		t.Fatal(err)
	}
	if hasRule() || first.ctx.Err() == nil {
		t.Fatal("scan or rule survived revocation")
	}
	if _, err := a.SetPluginEnabled("issue-detector", false); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginPermission(s.ID, localLabelPermission, true); err != nil {
		t.Fatal(err)
	}
	if hasRule() || pluginByID(t, a, s.ID).Active {
		t.Fatal("dependency bypassed")
	}
	if _, err := a.SetPluginEnabled("issue-detector", true); err != nil || !hasRule() {
		t.Fatal("dependency restart lost grant", err)
	}
	if _, err := a.RemoveLocalPlugin(s.ID, s.Local.Revision); err != nil || hasRule() {
		t.Fatal("rule still listed", err)
	}
}

func TestServerHasNoLocalPluginManager(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	data := pluginExample(t, "incident-notes.json")
	if _, err := localTestHost(t, path, "").InstallLocalPlugin("example.json", data); err != nil {
		t.Fatal(err)
	}
	a := &App{}
	a.plugins = loadPlugins(a, nil, path, "", []bundledPlugin{scratchPadPlugin})
	if len(a.GetPlugins()) != 1 {
		t.Fatal("server discovered desktop files")
	}
	if _, err := a.InstallLocalPlugin("example.json", data); err == nil {
		t.Fatal("server installed a plugin")
	}
	if _, err := a.RescanLocalPlugins(); err == nil {
		t.Fatal("server scanned a directory")
	}
	if _, err := a.PreviewLocalPluginFromGit(); err == nil {
		t.Fatal("server opened Git selection")
	}
	if _, err := a.InstallLocalPluginFromGit("token"); err == nil {
		t.Fatal("server installed a Git plugin")
	}
	if _, err := a.PreviewLocalPluginFromURL("https://plugins.example/tool.json"); err == nil {
		t.Fatal("server fetched a plugin URL")
	}
	if _, err := a.PreviewLocalPluginURLAsset("menu", "tool.json"); err == nil {
		t.Fatal("server fetched a release asset")
	}
	if _, err := a.CheckLocalPluginURLUpdate("local:tool", "revision"); err == nil {
		t.Fatal("server checked for updates")
	}
	if _, err := a.InstallLocalPluginFromURL("token"); err == nil {
		t.Fatal("server installed a downloaded plugin")
	}
	if _, err := a.RunLocalPlugin("local:resource-name", "", "text"); err == nil {
		t.Fatal("server ran an executable plugin")
	}
	if _, err := a.PreviewLocalPluginRelease("local:incident-notes", "1.0.0", ""); err == nil {
		t.Fatal("server reviewed a release")
	}
	if _, err := a.ApplyLocalPluginRelease("local:incident-notes", "1.0.0", "", ""); err == nil {
		t.Fatal("server changed a release")
	}
	if _, err := a.SetLocalPluginPinned("local:incident-notes", "", true); err == nil {
		t.Fatal("server pinned a release")
	}
	for _, method := range []string{
		"PreviewLocalPlugin", "InstallLocalPlugin", "RemoveLocalPlugin", "RescanLocalPlugins", "GetLocalPluginManager", "OpenLocalPluginFolder",
		"PreviewLocalPluginFromGit", "InstallLocalPluginFromGit", "RunLocalPlugin",
		"PreviewLocalPluginFromURL", "PreviewLocalPluginURLAsset", "CheckLocalPluginURLUpdate", "InstallLocalPluginFromURL",
		"PreviewLocalPluginRelease", "ApplyLocalPluginRelease", "SetLocalPluginPinned",
	} {
		if _, err := NewAppMethodCaller(a).CallMethod(method, nil); err == nil || !strings.Contains(err.Error(), "not found") {
			t.Fatalf("%s exposed over HTTP: %v", method, err)
		}
	}
}

func TestLocalPluginReviewRescan(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config", "plugins.json")
	a := localTestHost(t, path, "")
	const id = "local:incident-notes"
	empty, err := a.PreviewLocalPluginRescan()
	if err != nil || empty.Folder == "" || empty.Fingerprint == "" || len(empty.After) != 0 {
		t.Fatal(empty, err)
	}
	if _, err := os.Stat(filepath.Dir(path)); !os.IsNotExist(err) {
		t.Fatal("review created the plugins directory")
	}
	notes := pluginExample(t, "incident-notes.json")
	if _, err := a.InstallLocalPlugin("notes.json", notes); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginEnabled(id, true); err != nil {
		t.Fatal(err)
	}
	first, err := a.PreviewLocalPluginRescan()
	if err != nil || len(first.Before) != 1 || len(first.After) != 1 || !first.After[0].Active {
		t.Fatal(first, err)
	}
	if _, err := a.SetPluginPermission(id, "storage.draft", true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ApplyLocalPluginRescan(first.Fingerprint); err == nil {
		t.Fatal("accepted stale permission review")
	}
	file := filepath.Join(first.Folder, first.After[0].Local.File)
	write := func(name, data string) {
		t.Helper()
		if err := os.WriteFile(name, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(file, notes+"\n")
	write(filepath.Join(first.Folder, "new.yaml"), pluginExample(t, "external/pod-app-label.yaml"))
	write(filepath.Join(first.Folder, "broken.json"), "{}")
	changed, err := a.PreviewLocalPluginRescan()
	if err != nil || len(changed.After) != 2 || len(changed.Problems) != 1 ||
		changed.After[0].ID != id || changed.After[0].Enabled || changed.After[0].Permissions["storage.draft"] {
		t.Fatal(changed, err)
	}
	changed.Before[0].Permissions["storage.draft"] = false
	changed.Before[0].Local.Revision = "tampered"
	write(file, notes+"\n\n")
	if _, err := a.ApplyLocalPluginRescan(changed.Fingerprint); err == nil {
		t.Fatal("accepted stale file review")
	}
	actual := pluginByID(t, a, id)
	if !actual.Active || !actual.Permissions["storage.draft"] || actual.Local.Revision != first.Before[0].Local.Revision {
		t.Fatal("preview affected the running plugin", actual)
	}
	valid, err := a.PreviewLocalPluginRescan()
	if err != nil {
		t.Fatal(err)
	}
	list, err := a.ApplyLocalPluginRescan(valid.Fingerprint)
	if err != nil || len(list) != 3 || list[1].Enabled || list[1].Permissions["storage.draft"] || list[2].Active {
		t.Fatal(list, err)
	}
	if _, err := a.ApplyLocalPluginRescan(valid.Fingerprint); err == nil {
		t.Fatal("the review did not notice that the installed set had changed")
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	removed, err := a.PreviewLocalPluginRescan()
	if err != nil || len(removed.Before) != 2 || len(removed.After) != 1 || removed.After[0].ID == id {
		t.Fatal(removed, err)
	}
	if list, err := a.ApplyLocalPluginRescan(removed.Fingerprint); err != nil || len(list) != 2 {
		t.Fatal(list, err)
	}
	locked := localTestHost(t, path, "all")
	if _, err := locked.ApplyLocalPluginRescan(removed.Fingerprint); err == nil {
		t.Fatal("applied a rescan while locked")
	}
}

package app

import (
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

type pluginTransport func(*http.Request) string

func (fn pluginTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	data := fn(req)
	return &http.Response{StatusCode: http.StatusOK, Request: req, Header: http.Header{},
		Body: io.NopCloser(strings.NewReader(data)), ContentLength: int64(len(data))}, nil
}

const notesLink = "https://plugins.example/incident-notes.json"

func TestLocalPluginURLExternalRule(t *testing.T) {
	a := newIssueDetectorApp(t)
	const id = "local:pod-app-label"
	link := "https://github.com/example/oncall/blob/main/pod-app-label.yaml"
	data := pluginExample(t, "external/pod-app-label.yaml")
	a.plugins.local.links.Transport = pluginTransport(func(req *http.Request) string {
		if req.URL.String() != "https://raw.githubusercontent.com/example/oncall/main/pod-app-label.yaml" {
			t.Fatal(req.URL)
		}
		return data
	})
	if a.plugins.local.listing(id) != nil {
		t.Fatal("the example must work without an entry in the catalog")
	}
	review, err := a.PreviewLocalPluginFromURL(link)
	if err != nil || review.Plugin.ID != id || review.Plugin.Local.Download.URL != link ||
		review.Plugin.Local.Field != ".metadata.labels.app.kubernetes.io/name" {
		t.Fatal(review, err)
	}
	if _, err := a.InstallLocalPluginFromURL(review.Token); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginEnabled(id, true); err != nil || pluginByID(t, a, id).Active {
		t.Fatal("rule activated without permission", err)
	}
	if _, err := a.SetPluginPermission(id, localLabelPermission, true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.RescanLocalPlugins(); err != nil || !pluginByID(t, a, id).Active {
		t.Fatal("external rule did not survive rescan", err)
	}
	for _, rule := range a.ListIssueRules() {
		if rule.ID == id && !rule.IsBuiltin && slices.Equal(rule.Requires, []string{"pods"}) {
			return
		}
	}
	t.Fatal("external rule did not reach Issue Detector")
}

func TestLocalPluginURLLifecycle(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	a := localTestHost(t, path, "")
	const id = "local:incident-notes"
	data := strings.Replace(pluginExample(t, "incident-notes.json"), `"id":`, `"name":"On-call journal","id":`, 1)
	calls := 0
	transport := pluginTransport(func(r *http.Request) string {
		if r.URL.String() != notesLink {
			t.Errorf("unexpected download: %s", r.URL)
		}
		calls++
		return data
	})
	a.plugins.local.links.Transport = transport
	review, err := a.PreviewLocalPluginFromURL(notesLink)
	if err != nil || review.Plugin == nil || review.Plugin.Name != "On-call journal" || review.Token == "" || review.CurrentRevision != "" {
		t.Fatal(review, err)
	}
	info := review.Plugin.Local
	if info.Download.URL != notesLink || info.SourceFile != "incident-notes.json" || info.Download.DigestVerified ||
		info.Version != "SHA "+info.Revision[:12] || info.Retained {
		t.Fatal(info)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("preview changed preferences")
	}
	if _, err := a.InstallLocalPluginFromURL("wrong"); err == nil {
		t.Fatal("accepted wrong token")
	}
	// Neither a response changed after review nor edits to the public preview
	// may affect the host's copy.
	data = pluginExample(t, "releases/incident-notes-1.1.0.json")
	info.Download.URL = "https://changed.example/other.json"
	list, err := a.InstallLocalPluginFromURL(review.Token)
	if err != nil || len(list) != 2 || list[1].Enabled || list[1].Active || list[1].Local.Revision != info.Revision || calls != 1 {
		t.Fatal(list, calls, err)
	}
	list[1].Local.Download.URL = "modified"
	if _, err := a.InstallLocalPluginFromURL(review.Token); err == nil {
		t.Fatal("token used twice")
	}
	status := pluginByID(t, a, id)
	if status.Local.Download.URL != notesLink || status.Name != "On-call journal" {
		t.Fatal(status)
	}
	manager, err := a.GetLocalPluginManager()
	if err != nil || slices.ContainsFunc(manager.Catalog, func(v LocalPluginListing) bool { return v.ID == id }) {
		t.Fatalf("catalog conflict: %+v %v", manager, err)
	}
	if _, err := a.PreviewLocalPluginRelease(id, "1.1.0", info.Revision); err == nil {
		t.Fatal("catalog hijacked download")
	}
	if _, err := a.SetPluginEnabled(id, true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginPermission(id, "storage.draft", true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetLocalPluginPinned(id, info.Revision, true); err != nil {
		t.Fatal(err)
	}
	a = localTestHost(t, path, "")
	a.plugins.local.links.Transport = transport
	if s := pluginByID(t, a, id); !s.Active || !s.Permissions["storage.draft"] || !s.Local.Pinned || s.Local.Download.URL != notesLink {
		t.Fatal(s)
	}
	if _, err := a.CheckLocalPluginURLUpdate(id, info.Revision); err == nil || calls != 1 {
		t.Fatal("checked pinned download", calls, err)
	}
	if _, err := a.SetLocalPluginPinned(id, info.Revision, false); err != nil {
		t.Fatal(err)
	}
	update, err := a.CheckLocalPluginURLUpdate(id, info.Revision)
	if err != nil || update.CurrentRevision != info.Revision || !pluginByID(t, a, id).Active || update.Plugin.Local.Revision == info.Revision {
		t.Fatal(update, err)
	}
	if _, err := a.SetLocalPluginPinned(id, info.Revision, true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.InstallLocalPluginFromURL(update.Token); err == nil {
		t.Fatal("pin ignored during apply")
	}
	if _, err := a.SetLocalPluginPinned(id, info.Revision, false); err != nil {
		t.Fatal(err)
	}
	list, err = a.InstallLocalPluginFromURL(update.Token)
	if err != nil || len(list) != 2 || list[1].Enabled || list[1].Permissions["storage.draft"] || list[1].Local.PreviousVersion != info.Version || calls != 2 {
		t.Fatal(list, calls, err)
	}
	current := list[1].Local
	if change, err := a.CheckLocalPluginURLUpdate(id, current.Revision); err != nil || change != nil {
		t.Fatal(change, err)
	}
	if _, err := a.CheckLocalPluginURLUpdate(id, info.Revision); err == nil || calls != 3 {
		t.Fatal("fetched stale update")
	}
	if _, err := a.SetPluginPermission(id, "storage.draft", true); err != nil {
		t.Fatal(err)
	}
	rollback := changeRelease(t, a, id, info.Version, current.Revision)
	if rollback.Local.Download.URL != notesLink || rollback.Local.PreviousVersion != current.Version || calls != 3 {
		t.Fatal(rollback)
	}
	update, err = a.PreviewLocalPluginFromURL(notesLink)
	if err != nil || update.CurrentRevision != info.Revision {
		t.Fatal(update, err)
	}
	if _, err := a.RemoveLocalPlugin(id, info.Revision); err != nil {
		t.Fatal(err)
	}
	if _, err := a.InstallLocalPluginFromURL(update.Token); err == nil {
		t.Fatal("stale update became new install")
	}
	if item := catalogItem(t, a, id); item.Latest != "1.1.0" || item.MissingRevision != "" {
		t.Fatal(item)
	}
}

func TestLocalPluginURLGitHubWasm(t *testing.T) {
	const repo = "https://github.com/org/tools"
	const id = "local:resource-name"
	a := localTestHost(t, filepath.Join(t.TempDir(), "plugins.json"), "")
	tool := pluginExample(t, "resource-name.wasm")
	tag := "v1"
	name := "tool.wasm"
	requests := []string{}
	a.plugins.local.links.Transport = pluginTransport(func(r *http.Request) string {
		requests = append(requests, r.URL.Path)
		switch r.URL.Path {
		case "/repos/org/tools/releases/latest", "/repos/org/tools/releases/tags/v1":
			return fmt.Sprintf(`{"tag_name":%q,"assets":[{"name":"notes.json","id":32,"state":"uploaded","size":50},
				{"name":%q,"id":31,"state":"uploaded","digest":"sha256:%x","size":%d}]}`, tag, name, sha256.Sum256([]byte(tool)), len(tool))
		case "/repos/org/tools/releases/assets/31":
			return tool
		default:
			t.Error(r.URL)
			return ""
		}
	})
	menu, err := a.PreviewLocalPluginFromURL(repo + "/releases/tag/v1")
	if err != nil || menu.Plugin != nil || menu.Repository != "org/tools" || menu.Tag != "v1" || len(menu.Assets) != 2 || len(requests) != 1 {
		t.Fatal(menu, requests, err)
	}
	if _, err := a.InstallLocalPluginFromURL(menu.Token); err == nil {
		t.Fatal("installed from menu")
	}
	menu.Assets[1].Name = "fake.wasm"
	if _, err := a.PreviewLocalPluginURLAsset(menu.Token, "fake.wasm"); err == nil || len(requests) != 1 {
		t.Fatal("unlisted choice")
	}
	first, err := a.PreviewLocalPluginURLAsset(menu.Token, "tool.wasm")
	if err != nil {
		t.Fatal(err)
	}
	review, err := a.PreviewLocalPluginURLAsset(menu.Token, "tool.wasm")
	if err != nil || review.Plugin.ID != id || review.Plugin.Local.Version != "v1" || !review.Plugin.Local.Download.DigestVerified ||
		review.Plugin.Local.SourceFile != "tool.wasm" || review.Plugin.Local.Download.URL != repo+"/releases/tag/v1" {
		t.Fatal(review, err)
	}
	if _, err := a.InstallLocalPluginFromURL(first.Token); err == nil {
		t.Fatal("older review succeeded")
	}
	if _, err := a.InstallLocalPluginFromURL(review.Token); err != nil {
		t.Fatal(err)
	}
	rev := review.Plugin.Local.Revision
	if _, err := a.SetPluginEnabled(id, true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.RunLocalPlugin(id, rev, "API Gateway"); err == nil {
		t.Fatal("execution allowed before grant")
	}
	if _, err := a.SetPluginPermission(id, localRunPermission, true); err != nil {
		t.Fatal(err)
	}
	if out, err := a.RunLocalPlugin(id, rev, "API Gateway"); err != nil || out != "api-gateway" {
		t.Fatal(out, err)
	}
	tool = pluginExample(t, "releases/resource-name-1.1.0.wasm")
	if _, err := a.CheckLocalPluginURLUpdate(id, rev); err == nil || !strings.Contains(err.Error(), "checksum") {
		t.Fatal("reused tag was accepted", err)
	}
	tag = "v2"
	name = "renamed.wasm"
	before := len(requests)
	if _, err := a.CheckLocalPluginURLUpdate(id, rev); err == nil || !strings.Contains(err.Error(), "Add plugin") || len(requests) != before+1 {
		t.Fatal("ambiguous update should ask for file selection before download", requests, err)
	}
	if s := pluginByID(t, a, id); !s.Active || !s.Permissions[localRunPermission] || s.Local.Revision != rev {
		t.Fatal("failed checks changed the active tool", s)
	}
	renamed, err := a.PreviewLocalPluginFromURL(repo + "/releases/latest/download/renamed.wasm")
	if err != nil || renamed.CurrentRevision != rev || renamed.Plugin.Local.SourceFile != name {
		t.Fatal("cannot explicitly select renamed asset", err)
	}
	name = "tool.wasm"
	update, err := a.CheckLocalPluginURLUpdate(id, rev)
	if err != nil || update.Plugin.Local.Version != "v2" || !strings.HasSuffix(requests[len(requests)-2], "/latest") {
		t.Fatal(requests, update, err)
	}
	if _, err := a.InstallLocalPluginFromURL(update.Token); err != nil {
		t.Fatal(err)
	}
	if s := pluginByID(t, a, id); s.Active || s.Enabled || s.Permissions[localRunPermission] {
		t.Fatal(s)
	}
	if s := changeRelease(t, a, id, "v1", update.Plugin.Local.Revision); s.Local.Download.Tag != "v1" || !s.Local.Download.DigestVerified {
		t.Fatal(s)
	}
}

func TestLocalPluginURLIsolation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	a := localTestHost(t, path, "")
	data := pluginExample(t, "incident-notes.json")
	client := pluginTransport(func(*http.Request) string { return data })
	a.plugins.local.links.Transport = client
	const id = "local:incident-notes"
	review, err := a.PreviewLocalPluginFromURL(notesLink)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.InstallLocalPluginFromURL(review.Token); err != nil {
		t.Fatal(err)
	}
	rev := review.Plugin.Local.Revision
	data = pluginExample(t, "releases/incident-notes-1.1.0.json")
	if _, err := a.PreviewLocalPluginFromURL("https://different.example/editor.json"); err == nil {
		t.Fatal("switched origin")
	}
	data = strings.Replace(data, "incident-notes", "other-notes", 1)
	if _, err := a.CheckLocalPluginURLUpdate(id, rev); err == nil {
		t.Fatal("changed ID")
	}
	if err := os.WriteFile(filepath.Join(a.plugins.local.dir, review.Plugin.Local.File), []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.RescanLocalPlugins(); err != nil {
		t.Fatal(err)
	}
	item := catalogItem(t, a, id)
	if item.MissingRevision != rev || item.UpdateVersion != "" || len(item.Releases) > 0 || item.Name != id {
		t.Fatal(item)
	}
	if _, err := a.RemoveLocalPlugin(id, rev); err != nil {
		t.Fatal(err)
	}
	data = pluginExample(t, "incident-notes.json")
	changeRelease(t, a, id, "1.0.0", "")
	if _, err := a.PreviewLocalPluginFromURL(notesLink); err == nil {
		t.Fatal("overwrote bundled example")
	}
	b := localTestHost(t, filepath.Join(t.TempDir(), "plugins.json"), "incident-notes")
	b.plugins.local.links.Transport = client
	if _, err := b.PreviewLocalPluginFromURL(notesLink); err == nil {
		t.Fatal("accepted blocked plugin")
	}
}

func TestLocalPluginURLDoesNotLockHostDuringDownload(t *testing.T) {
	a := localTestHost(t, filepath.Join(t.TempDir(), "plugins.json"), "")
	started := make(chan struct{})
	done := make(chan error, 1)
	data := pluginExample(t, "incident-notes.json")
	a.plugins.local.links.Transport = pluginTransport(func(r *http.Request) string {
		if r.URL.Path == "/slow.json" {
			close(started)
			<-r.Context().Done()
		}
		return data
	})
	go func() { _, err := a.PreviewLocalPluginFromURL("https://plugins.example/slow.json"); done <- err }()
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("request never started")
	}
	if !a.plugins.mu.TryLock() {
		t.Fatal("host locked during network I/O")
	}
	a.plugins.mu.Unlock()
	review, err := a.PreviewLocalPluginFromURL(notesLink)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("superseded download accepted")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("old review not canceled")
	}
	if _, err := a.InstallLocalPluginFromURL(review.Token); err != nil {
		t.Fatal(err)
	}
}

func TestLocalPluginURLMissingRollbackIsNotOffered(t *testing.T) {
	a := localTestHost(t, filepath.Join(t.TempDir(), "plugins.json"), "")
	const id = "local:incident-notes"
	var data string
	a.plugins.local.links.Transport = pluginTransport(func(_ *http.Request) string { return data })
	install := func(path string) *LocalPluginInfo {
		data = pluginExample(t, path)
		preview, err := a.PreviewLocalPluginFromURL(notesLink)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := a.InstallLocalPluginFromURL(preview.Token); err != nil {
			t.Fatal(err)
		}
		return pluginByID(t, a, id).Local
	}
	first := install("incident-notes.json")
	latest := install("releases/incident-notes-1.1.0.json")
	if latest.PreviousVersion != first.Version {
		t.Fatalf("expected the previous copy to be available: %+v", latest)
	}
	backup := filepath.Join(a.plugins.local.dir, first.File)
	if err := os.WriteFile(backup, []byte("not the original file"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.RescanLocalPlugins(); err != nil {
		t.Fatal(err)
	}
	current := pluginByID(t, a, id)
	if current.Local.PreviousVersion != "" || current.Local.Revision != latest.Revision {
		t.Fatalf("offered an invalid rollback copy: %+v", current.Local)
	}
	manager, err := a.GetLocalPluginManager()
	if err != nil || !strings.Contains(strings.Join(manager.Problems, " "), "no usable rollback") {
		t.Fatal(manager, err)
	}
	if _, err := a.PreviewLocalPluginRelease(id, first.Version, latest.Revision); err == nil {
		t.Fatal("accepted an altered rollback file")
	}
}

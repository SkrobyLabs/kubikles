package app

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

func localGitRepo(t *testing.T) (string, func(...string) string) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("Git is unavailable")
	}
	root := filepath.Join(t.TempDir(), "Plugin examples")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	git := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-c", "user.name=Plugin Test", "-c", "user.email=plugin@example.invalid",
			"-c", "commit.gpgsign=false", "-c", "core.hooksPath=" + os.DevNull}, args...)...)
		cmd.Dir = root
		cmd.Env = []string{"GIT_CONFIG_GLOBAL=" + os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "HOME=" + root, "LC_ALL=C"}
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v (%s)", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git("init", "-q")
	return root, git
}

func selectGitFile(t *testing.T, file string) {
	t.Helper()
	prev := chooseGitPluginFile
	chooseGitPluginFile = func(context.Context, runtime.OpenDialogOptions) (string, error) { return file, nil }
	t.Cleanup(func() { chooseGitPluginFile = prev })
}

func TestLocalPluginGitCommittedSnapshot(t *testing.T) {
	root, git := localGitRepo(t)
	path := filepath.Join(t.TempDir(), "plugins.json")
	a := localTestHost(t, path, "")
	file := filepath.Join(root, "nested folder", "-notes [dev].json")
	if err := os.Mkdir(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	write := func(data string) {
		t.Helper()
		if err := os.WriteFile(file, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	first := pluginExample(t, "incident-notes.json")
	write(first)
	git("add", ".")
	git("commit", "-qm", "First plugin")
	commit := git("rev-parse", "HEAD")
	selectGitFile(t, file)
	write("uncommitted working copy")
	// The app may be launched by another tool with Git overrides set.
	t.Setenv("GIT_DIR", t.TempDir())
	review, err := a.PreviewLocalPluginFromGit()
	if err != nil {
		t.Fatal(err)
	}
	g := review.Plugin.Local.Git
	if g.Repository != "Plugin examples" || g.Path != "nested folder/-notes [dev].json" || g.Commit != commit ||
		review.Plugin.Active || len(a.GetPlugins()) != 1 {
		t.Fatal("incorrect preview", review, g)
	}
	if _, err := a.InstallLocalPluginFromGit("stale"); err == nil {
		t.Fatal("accepted another token")
	}
	write(strings.Replace(first, "incident-notes", "new-notes", 1))
	git("commit", "-qam", "Change HEAD after preview")
	if git("rev-parse", "HEAD") == commit {
		t.Fatal("HEAD did not move")
	}
	if err := os.Rename(root, root+" moved"); err != nil {
		t.Fatal(err)
	}
	list, err := a.InstallLocalPluginFromGit(review.Token)
	if err != nil || len(list) != 2 {
		t.Fatal(list, err)
	}
	s := list[1]
	if s.ID != "local:incident-notes" || s.Active || s.Enabled || s.Permissions["storage.draft"] || *s.Local.Git != *g {
		t.Fatal("did not install the reviewed version with grants off", s)
	}
	installed := filepath.Join(a.plugins.local.dir, s.Local.File)
	if data, err := os.ReadFile(installed); err != nil || !bytes.Equal(data, []byte(first)) {
		t.Fatal("installed bytes differ from the reviewed commit")
	}
	s.Local.Git.Commit = "mutated"
	if _, err := a.InstallLocalPluginFromGit(review.Token); err == nil {
		t.Fatal("successful review replayed")
	}
	if _, err := a.SetPluginEnabled(s.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginPermission(s.ID, "storage.draft", true); err != nil {
		t.Fatal(err)
	}
	a = localTestHost(t, path, "")
	restored := pluginByID(t, a, s.ID)
	if !restored.Active || !restored.Permissions["storage.draft"] || restored.Local.Git.Commit != commit {
		t.Fatal("missing source or approval after restart")
	}
	if err := os.WriteFile(installed, []byte(first+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	list, err = a.RescanLocalPlugins()
	if err != nil || list[1].Local.Git != nil || list[1].Enabled || list[1].Permissions["storage.draft"] {
		t.Fatal("edited file retained Git attribution or approval", err)
	}
}

func TestLocalPluginGitSelectionAndLimits(t *testing.T) {
	dir, git := localGitRepo(t)
	a := localTestHost(t, filepath.Join(t.TempDir(), "plugins.json"), "")
	selectGitFile(t, "")
	if result, err := a.PreviewLocalPluginFromGit(); err != nil || result != nil {
		t.Fatal("cancel should have no effect")
	}
	file := filepath.Join(dir, "rule.yaml")
	if err := os.WriteFile(file, []byte(pluginExample(t, "team-ownership.yaml")), 0600); err != nil {
		t.Fatal(err)
	}
	selectGitFile(t, file)
	if _, err := a.PreviewLocalPluginFromGit(); err == nil {
		t.Fatal("accepted a repo with no commits")
	}
	big := filepath.Join(dir, "big.json")
	if err := os.WriteFile(big, bytes.Repeat([]byte{' '}, maxLocalPluginBytes+1), 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link.yaml")
	linked := os.Symlink("rule.yaml", link) == nil
	git("add", ".")
	git("commit", "-qm", "Add samples")
	for _, name := range []string{big, filepath.Join(dir, "missing.yaml")} {
		if _, err := readGitPlugin(context.Background(), name); err == nil {
			t.Fatalf("accepted %s", name)
		}
	}
	if linked {
		if _, err := readGitPlugin(context.Background(), link); err == nil {
			t.Fatal("accepted a symlink")
		}
	}
	first, err := a.PreviewLocalPluginFromGit()
	if err != nil {
		t.Fatal(err)
	}
	second, err := a.PreviewLocalPluginFromGit()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.InstallLocalPluginFromGit(first.Token); err == nil {
		t.Fatal("accepted superseded selection")
	}
	list, err := a.InstallLocalPluginFromGit(second.Token)
	if err != nil || list[1].Local.Kind != "issue-rule" || list[1].Local.Git.Path != "rule.yaml" {
		t.Fatal("could not install YAML from Git", list, err)
	}
	if _, err := a.PreviewLocalPluginFromGit(); err == nil {
		t.Fatal("accepted duplicate install")
	}
}

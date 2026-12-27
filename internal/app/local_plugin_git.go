package app

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// LocalPluginGitSource records an immutable source without exposing a local
// directory or a remote URL. Replacing the installed bytes drops this origin.
type LocalPluginGitSource struct {
	Repository string `json:"repository"`
	Path       string `json:"path"`
	Commit     string `json:"commit"`
}

type LocalPluginGitReview struct {
	Plugin PluginStatus `json:"plugin"`
	Token  string       `json:"token"`
}

// Keep only the last selection. Installation consumes the bytes reviewed even
// if HEAD moves, the checkout disappears or the working tree has local edits.
type gitPluginSnapshot struct {
	source LocalPluginGitSource
	data   []byte
	token  string
}

var gitObjectID = regexp.MustCompile(`^[0-9a-f]{40}([0-9a-f]{24})?$`)
var chooseGitPluginFile = runtime.OpenFileDialog

// Read only committed objects through Git plumbing. Ignore inherited repository
// overrides. Never check out files, apply filters, invoke hooks or fetch objects.
func readLocalGit(ctx context.Context, dir string, args ...string) ([]byte, error) {
	flags := []string{"--no-pager", "--literal-pathspecs", "--no-replace-objects",
		"-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + os.DevNull, "-c", "protocol.allow=never"}
	cmd := exec.CommandContext(ctx, "git", append(flags, args...)...)
	cmd.Dir = dir
	cmd.Env = []string{
		"GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=" + os.DevNull, "GIT_ALLOW_PROTOCOL=",
		"GIT_NO_LAZY_FETCH=1", "GIT_TERMINAL_PROMPT=0", "GIT_OPTIONAL_LOCKS=0", "LC_ALL=C",
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("cannot run Git. Check that Git is installed: %w", err)
	}
	data, readErr := io.ReadAll(io.LimitReader(stdout, maxLocalPluginBytes+1))
	stdout.Close()
	err = cmd.Wait()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if len(data) > maxLocalPluginBytes {
		return nil, errors.New("Git plugin exceeds 64 KiB")
	}
	if readErr != nil || err != nil {
		return nil, errors.New("cannot read a local Git commit. Choose a tracked plugin in a repository with a commit")
	}
	return data, nil
}

func readGitPlugin(ctx context.Context, file string) (*gitPluginSnapshot, error) {
	dir, name := filepath.Split(file)
	if !filepath.IsAbs(file) || name == "" || !validPluginText(name, 255) {
		return nil, errors.New("select a local plugin file in a Git checkout")
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	out, err := readLocalGit(ctx, dir, "rev-parse", "--show-toplevel", "--show-prefix", "--verify", "HEAD^{commit}")
	if err != nil {
		return nil, err
	}
	fields := strings.Split(strings.TrimSuffix(string(out), "\n"), "\n")
	if len(fields) != 3 || !gitObjectID.MatchString(fields[2]) {
		return nil, errors.New("could not resolve the local Git repository and HEAD")
	}
	source := LocalPluginGitSource{Repository: filepath.Base(fields[0]), Path: fields[1] + name, Commit: fields[2]}
	if !validPluginText(source.Repository, 255) || !validPluginText(source.Path, 4096) {
		return nil, errors.New("unsupported Git repository or file name")
	}
	entry, err := readLocalGit(ctx, dir, "ls-tree", "-z", source.Commit, "--", name)
	if err != nil {
		return nil, err
	}
	header, path, found := bytes.Cut(entry, []byte{'\t'})
	parts := strings.Fields(string(header))
	if !found || string(path) != name+"\x00" || len(parts) != 3 ||
		(parts[0] != "100644" && parts[0] != "100755") || parts[1] != "blob" || !gitObjectID.MatchString(parts[2]) {
		return nil, errors.New("choose a regular file tracked in HEAD. Commit new files first")
	}
	data, err := readLocalGit(ctx, dir, "cat-file", "blob", parts[2])
	if err != nil {
		return nil, err
	}
	return &gitPluginSnapshot{source: source, data: data, token: rand.Text()}, nil
}

// PreviewLocalPluginFromGit uses a native dialog. The bridge accepts neither a
// repository path nor Git flags, refs or a remote address.
func (a *App) PreviewLocalPluginFromGit() (*LocalPluginGitReview, error) {
	h, err := a.localHost()
	if err != nil {
		return nil, err
	}
	if reason := h.local.manager.ReadOnlyReason; reason != "" {
		return nil, errors.New(reason)
	}
	path, err := chooseGitPluginFile(a.ctx, runtime.OpenDialogOptions{
		Title:   "Select a plugin in a local Git checkout (uses HEAD)",
		Filters: []runtime.FileFilter{{DisplayName: "Kubikles plugins", Pattern: "*.json;*.yaml;*.yml;*.wasm"}},
	})
	if err != nil || path == "" {
		return nil, err
	}
	snapshot, err := readGitPlugin(a.ctx, path)
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	status, err := h.local.preview(snapshot.source.Path, snapshot.data)
	if err != nil {
		return nil, err
	}
	h.local.gitReview = snapshot
	source := snapshot.source
	status.Local.Git = &source
	return &LocalPluginGitReview{Plugin: status, Token: snapshot.token}, nil
}

func (a *App) InstallLocalPluginFromGit(token string) ([]PluginStatus, error) {
	h, err := a.localHost()
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	snapshot := h.local.gitReview
	if snapshot == nil || snapshot.token != token {
		return nil, errors.New("this Git preview is no longer current. Select the file again")
	}
	list, err := h.installLocal(a, snapshot.source.Path, snapshot.data, &snapshot.source)
	if err == nil {
		h.local.gitReview = nil
	}
	return list, err
}

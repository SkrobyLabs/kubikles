package pluginlink

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Source is safe to retain. It never contains API redirects, query strings,
// credentials or a claim supplied by a plugin manifest.
type Source struct {
	URL            string `json:"url"`
	Repository     string `json:"repository,omitempty"`
	Tag            string `json:"tag,omitempty"`
	DeliveryHost   string `json:"deliveryHost,omitempty"`
	DigestVerified bool   `json:"digestVerified,omitempty"`
}

func (s Source) Version(revision string) string {
	if s.Tag != "" {
		return s.Tag
	}
	return "SHA " + revision[:min(12, len(revision))]
}

// Valid checks a saved origin without contacting it.
func (s Source) Valid() bool {
	target, err := parse(s.URL)
	return err == nil && target.origin == s.URL && target.repository == s.Repository &&
		target.tag == s.Tag && (s.Repository == "" || s.Tag != "") && (!s.DigestVerified || s.Repository != "") &&
		!strings.ContainsAny(s.DeliveryHost, "/?#@\\") && plain(s.DeliveryHost, 255)
}

func (s Source) UpdateURL() string {
	if s.Repository != "" {
		return "https://github.com/" + s.Repository
	}
	return s.URL
}

type Asset struct {
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	id     int64
	digest string
}

type Selection struct {
	Repository string
	Tag        string
	Assets     []Asset
	origin     string
	direct     string
}

type target struct {
	origin     string
	direct     string
	repository string
	tag        string
	name       string
}

var repoName = regexp.MustCompile(`^[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+$`)
var digest = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

func plain(text string, max int) bool {
	return utf8.ValidString(text) && len(text) <= max && strings.IndexFunc(text, func(r rune) bool {
		return unicode.IsControl(r) || unicode.Is(unicode.Cf, r)
	}) == -1
}

func pluginFile(name string) bool {
	return plain(name, 255) && !strings.ContainsAny(name, "/\\") &&
		slices.Contains([]string{".json", ".yaml", ".yml", ".wasm"}, strings.ToLower(path.Ext(name)))
}

func validTag(tag string) bool {
	return tag != "" && plain(tag, 128) && !strings.ContainsAny(tag, "\\?#") &&
		path.Clean(tag) == tag && tag != "." && tag != ".." && !strings.HasPrefix(tag, "/") && !strings.HasPrefix(tag, "../")
}

func parse(raw string) (target, error) {
	var t target
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil || !plain(raw, 2048) || !plain(u.Path, 2048) || strings.Contains(u.Path, "\\") {
		return t, errors.New("enter a valid HTTPS link to a plugin or GitHub release")
	}
	if err := checkDestination(u); err != nil {
		return t, err
	}
	u.Host = strings.TrimSuffix(strings.ToLower(u.Host), ":443")
	github := u.Host == "github.com" || u.Host == "www.github.com"
	if u.RawQuery != "" && !(github && (u.RawQuery == "raw=true" || u.RawQuery == "raw=1" || u.RawQuery == "download=1")) {
		return t, errors.New("use a permanent HTTPS link without query parameters or credentials")
	}
	u.Fragment, u.RawFragment, u.RawQuery, u.ForceQuery = "", "", "", false
	if !github {
		name := path.Base(u.Path)
		if !pluginFile(name) && path.Ext(name) != "" {
			return t, errors.New("choose a .json, .yaml, .yml or .wasm file. Source code and archives cannot be installed")
		}
		t.origin, t.direct, t.name = u.String(), u.String(), name
		return t, nil
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(parts) < 2 {
		return t, errors.New("paste a GitHub repository, release or plugin file link")
	}
	repository := strings.TrimSuffix(parts[1], ".git")
	repo := parts[0] + "/" + repository
	if !repoName.MatchString(repo) || repository == "." || repository == ".." {
		return t, errors.New("invalid GitHub repository")
	}
	extra := parts[2:]
	if len(extra) >= 3 && (extra[0] == "blob" || extra[0] == "raw") {
		name := path.Base(u.Path)
		if !pluginFile(name) {
			return t, errors.New("select a ready-to-use JSON, YAML or WebAssembly file. The author must compile source code to .wasm first")
		}
		u.Host = "github.com"
		t.origin, t.name = u.String(), name
		t.direct = (&url.URL{Scheme: "https", Host: "raw.githubusercontent.com", Path: "/" + repo + "/" + strings.Join(extra[1:], "/")}).String()
		return t, nil
	}
	t.repository = repo
	switch {
	case len(extra) == 0 || (extra[0] == "releases" && (len(extra) == 1 || len(extra) == 2 && extra[1] == "latest")):
	case len(extra) >= 3 && extra[0] == "releases" && extra[1] == "tag":
		t.tag = strings.Join(extra[2:], "/")
	case len(extra) == 4 && extra[0] == "releases" && extra[1] == "latest" && extra[2] == "download":
		t.name = extra[3]
	case len(extra) >= 4 && extra[0] == "releases" && extra[1] == "download":
		t.tag = strings.Join(extra[2:len(extra)-1], "/")
		t.name = extra[len(extra)-1]
	default:
		return t, errors.New("paste a GitHub repository, release or ready-to-use plugin file link")
	}
	if (t.tag != "" && !validTag(t.tag)) || (t.name != "" && !pluginFile(t.name)) {
		return t, errors.New("unsupported GitHub release link. Choose a JSON, YAML or WebAssembly asset")
	}
	t.origin = releaseURL(repo, t.tag)
	return t, nil
}

func releaseURL(repo, tag string) string {
	return "https://github.com/" + repo + "/releases/tag/" + url.PathEscape(tag)
}

// Resolve only fetches metadata for a GitHub release. Direct links and a
// GitHub file selected in the browser have exactly one candidate.
func (c Client) Resolve(ctx context.Context, raw string) (Selection, error) {
	var s Selection
	t, err := parse(raw)
	if err != nil {
		return s, err
	}
	if t.direct != "" {
		return Selection{origin: t.origin, direct: t.direct, Assets: []Asset{{Name: t.name}}}, nil
	}
	endpoint := "https://api.github.com/repos/" + t.repository + "/releases/"
	if t.tag == "" {
		endpoint += "latest"
	} else {
		endpoint += "tags/" + url.PathEscape(t.tag)
	}
	res, err := c.get(ctx, endpoint, githubMetadata, maxReleaseBytes)
	if err != nil {
		return s, err
	}
	var release struct {
		Tag        string `json:"tag_name"`
		Draft      bool   `json:"draft"`
		Prerelease bool   `json:"prerelease"`
		Assets     []struct {
			ID     int64  `json:"id"`
			Name   string `json:"name"`
			State  string `json:"state"`
			Size   int64  `json:"size"`
			Digest string `json:"digest"`
		} `json:"assets"`
	}
	if json.Unmarshal(res.data, &release) != nil || !validTag(release.Tag) || release.Draft ||
		(t.tag != "" && t.tag != release.Tag) || (t.tag == "" && release.Prerelease) {
		return s, errors.New("GitHub did not return the requested published release")
	}
	s.Repository, s.Tag = t.repository, release.Tag
	s.origin = releaseURL(s.Repository, s.Tag)
	seen := map[string]bool{}
	for _, file := range release.Assets {
		if !pluginFile(file.Name) || file.State != "uploaded" || file.Size <= 0 || file.Size > MaxBytes || file.ID <= 0 ||
			(t.name != "" && t.name != file.Name) {
			continue
		}
		if seen[file.Name] {
			return Selection{}, errors.New("ambiguous release asset name")
		}
		seen[file.Name] = true
		s.Assets = append(s.Assets, Asset{file.Name, file.Size, file.ID, file.Digest})
	}
	if len(s.Assets) == 0 {
		return s, errors.New("no matching plugin files in this release. Choose a .json, .yaml, .yml or compiled .wasm asset up to 64 KiB")
	}
	return s, nil
}

type File struct {
	Name   string
	Data   []byte
	Source Source
}

func (c Client) Download(ctx context.Context, s Selection, name string) (File, error) {
	var f File
	i := slices.IndexFunc(s.Assets, func(a Asset) bool { return a.Name == name })
	if i < 0 {
		return f, errors.New("choose a file from this release")
	}
	file := s.Assets[i]
	address, accept := s.direct, "*/*"
	if s.Repository != "" {
		address = fmt.Sprintf("https://api.github.com/repos/%s/releases/assets/%d", s.Repository, file.id)
		accept = "application/octet-stream"
		if file.digest != "" && !digest.MatchString(file.digest) {
			return f, errors.New("GitHub returned an unsupported asset checksum")
		}
	}
	res, err := c.get(ctx, address, accept, MaxBytes)
	if err != nil {
		return f, err
	}
	if (file.Size > 0 && file.Size != int64(len(res.data))) || (file.digest != "" && file.digest != fmt.Sprintf("sha256:%x", sha256.Sum256(res.data))) {
		return f, errors.New("the downloaded file does not match the published size or SHA-256. Reopen the release")
	}
	if !pluginFile(name) {
		switch res.mediaType {
		case "application/json":
			name = "plugin.json"
		case "application/yaml", "text/yaml", "application/x-yaml":
			name = "plugin.yaml"
		case "application/wasm":
			name = "plugin.wasm"
		default:
			return f, errors.New("use a direct .json, .yaml, .yml or .wasm download link")
		}
	}
	source := Source{URL: s.origin, Repository: s.Repository, Tag: s.Tag, DigestVerified: file.digest != "", DeliveryHost: res.host}
	return File{name, res.data, source}, nil
}

package helm

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
	"oras.land/oras-go/v2/registry/remote"
	"oras.land/oras-go/v2/registry/remote/auth"
)

// ChartIndex carries only chart names and versions. No URLs from chart
// entries, repository configuration or credential material cross the bridge.
type ChartIndex struct {
	Host   string              `json:"host"`
	State  string              `json:"state"`
	Count  int                 `json:"count"`
	Charts map[string][]string `json:"charts"`
}

func cachePath(directory, name string) string {
	if directory == "" || name == "" || strings.ContainsAny(name, "/\\") || filepath.Base(name) != name {
		return ""
	}
	return filepath.Join(directory, name+"-index.yaml")
}

func cachedAt(directory, name string) string {
	info, err := os.Lstat(cachePath(directory, name))
	if err != nil || !info.Mode().IsRegular() {
		return ""
	}
	return info.ModTime().UTC().Format(time.RFC3339)
}

// Use Helm's configured cache, even if the remote source is down.
func (c *Client) CachedCharts(name string) (*ChartIndex, error) {
	sources, err := c.ListRepositories()
	if err != nil {
		return nil, err
	}
	for _, repo := range sources {
		if repo.Name != name {
			continue
		}
		if repo.IndexAt == "" {
			return nil, fmt.Errorf("no cached index for %s", name)
		}
		file, err := os.Open(cachePath(c.repositoryCache(), name))
		if err != nil {
			return nil, fmt.Errorf("cannot read the cached index")
		}
		defer file.Close()
		return parseIndex(file, false)
	}
	return nil, fmt.Errorf("repository is no longer configured")
}

func parseIndex(r io.Reader, sample bool) (*ChartIndex, error) {
	var index struct {
		APIVersion string `yaml:"apiVersion"`
		Entries    map[string][]struct {
			Version string `yaml:"version"`
		} `yaml:"entries"`
	}
	// Limit decompressed bytes as well as the preview returned to the UI.
	limited := &io.LimitedReader{R: r, N: 64 << 20}
	err := yaml.NewDecoder(limited).Decode(&index)
	if limited.N == 0 {
		return nil, fmt.Errorf("chart index exceeds the 64 MiB preview limit")
	}
	if err != nil || index.APIVersion == "" || index.Entries == nil {
		return nil, fmt.Errorf("expected a Helm chart index with apiVersion and entries")
	}
	result := &ChartIndex{State: "Readable", Count: len(index.Entries), Charts: map[string][]string{}}
	names := make([]string, 0, len(index.Entries))
	for name := range index.Entries {
		names = append(names, name)
	}
	sort.Strings(names)
	if sample && len(names) > 5 {
		names = names[:5]
	}
	for _, name := range names {
		versions := index.Entries[name]
		if sample && len(versions) > 3 {
			versions = versions[:3]
		}
		for _, v := range versions {
			if v.Version != "" {
				result.Charts[name] = append(result.Charts[name], v.Version)
			}
		}
	}
	return result, nil
}

// PreviewIndex makes one explicitly requested anonymous index lookup.
// Surface cross-origin redirects before following them or saving a source.
func (c *Client) PreviewIndex(address string) (*ChartIndex, error) {
	u, err := url.Parse(strings.TrimSpace(address))
	if err != nil || u.User != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") || u.RawQuery != "" || u.Fragment != "" {
		return nil, fmt.Errorf("enter an HTTP or HTTPS repository address without credentials, query or fragment")
	}
	if !strings.HasSuffix(u.Path, "/index.yaml") {
		u = u.JoinPath("index.yaml")
	}
	client := http.Client{Timeout: 15 * time.Second, CheckRedirect: func(next *http.Request, via []*http.Request) error {
		if len(via) >= 4 || next.URL.User != nil || next.URL.Host != u.Host || next.URL.Scheme != u.Scheme {
			return http.ErrUseLastResponse
		}
		return nil
	}}
	resp, err := client.Get(u.String())
	if err != nil {
		return nil, fmt.Errorf("could not read index.yaml at %s", u.Host)
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return &ChartIndex{Host: u.Host, State: "Authentication required or access denied"}, nil
	case resp.StatusCode >= 300 && resp.StatusCode < 400:
		location, err := resp.Location()
		if err != nil || location.Host == "" {
			return nil, fmt.Errorf("unresolved index redirect")
		}
		return &ChartIndex{Host: location.Host, State: "Redirect · check the destination before continuing"}, nil
	case resp.StatusCode != http.StatusOK:
		return nil, fmt.Errorf("index.yaml returned HTTP %d", resp.StatusCode)
	}
	result, err := parseIndex(resp.Body, true)
	if err != nil {
		return nil, err
	}
	result.Host = resp.Request.URL.Host
	return result, nil
}

// PreviewOCI reads one tag page against the selected repository. It uses
// an in-memory client and never writes to Helm's registry credential store.
func (c *Client) PreviewOCI(host, path, username, password string) (*ChartIndex, error) {
	if host == "" || path == "" || strings.ContainsAny(host, "/@?#\\") || strings.ContainsAny(path, "@:#?\\") {
		return nil, fmt.Errorf("enter a registry host and repository path without tag or digest")
	}
	repo, err := remote.NewRepository(host + "/" + path)
	if err != nil || repo.Reference.Registry != host || repo.Reference.Repository != path {
		return nil, fmt.Errorf("invalid OCI repository")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	repo.TagListPageSize = 10
	repo.Client = &auth.Client{
		Credential: auth.StaticCredential(host, auth.Credential{Username: username, Password: password}),
		Client:     &http.Client{CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }},
	}
	result := &ChartIndex{Host: host, State: "Readable tags", Charts: map[string][]string{}}
	done := errors.New("sample complete")
	err = repo.Tags(ctx, "", func(tags []string) error {
		if len(tags) > 10 {
			tags = tags[:10]
		}
		result.Charts[path] = tags
		result.Count = len(tags)
		return done
	})
	if err != nil && !errors.Is(err, done) {
		return nil, fmt.Errorf("could not list tags for %s/%s. Check repository access and the account", host, path)
	}
	return result, nil
}

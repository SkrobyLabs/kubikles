package helm

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestChartIndexCache(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "repo-index.yaml"), []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	if cachedAt(dir, "repo") == "" || cachePath(dir, "../repo") != "" || cachedAt(dir, "missing") != "" {
		t.Fatal("unexpected cache lookup")
	}
	for _, sample := range []bool{true, false} {
		index, err := parseIndex(strings.NewReader("apiVersion: v1\nentries:\n  api: [{version: 2.0}, {version: 1.2.1}, {version: 1.2.0}, {version: 1.1.0}]"), sample)
		if err != nil || index.Count != 1 || index.Charts["api"][0] != "2.0" || sample != (len(index.Charts["api"]) == 3) {
			t.Fatalf("index %#v, %v", index, err)
		}
	}
}

func TestPreviewHelmSource(t *testing.T) {
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/charts/index.yaml":
			_, _ = w.Write([]byte("apiVersion: v1\nentries: {api: [{version: '1.2.0'}]}"))
		case "/private/index.yaml":
			w.WriteHeader(401)
		case "/moved/index.yaml":
			http.Redirect(w, r, "https://other.example.invalid/index.yaml", 302)
		default:
			w.WriteHeader(404)
		}
	}))
	defer host.Close()
	client := &Client{}
	for path, want := range map[string]string{"/charts": "Readable", "/private": "Authentication required", "/moved": "Redirect"} {
		result, err := client.PreviewIndex(host.URL + path)
		if err != nil || !strings.HasPrefix(result.State, want) {
			t.Fatalf("%s returned %#v, %v", path, result, err)
		}
	}
	for _, test := range []string{"file:///test", "https://user:pass@example.invalid/", "oci://charts", "https://charts.invalid/?credential=x"} {
		if _, err := client.PreviewIndex(test); err == nil {
			t.Errorf("unexpected preview of unsupported source")
		}
	}
	if _, err := client.PreviewOCI("oci://charts", "repo", "", ""); err == nil {
		t.Fatal("expected invalid registry host")
	}
}

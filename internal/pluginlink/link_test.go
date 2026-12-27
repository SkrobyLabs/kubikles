package pluginlink

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (rt roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return rt(r) }

// Send real HTTPS requests to the fixture while leaving production URL and
// redirect rules intact. No external network, platform credentials or DNS.
func fixture(t *testing.T, serve http.HandlerFunc) Client {
	t.Helper()
	server := httptest.NewTLSServer(serve)
	t.Cleanup(server.Close)
	dest, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	transport := server.Client().Transport
	return Client{Transport: roundTrip(func(req *http.Request) (*http.Response, error) {
		r := req.Clone(req.Context())
		r.Host, r.URL.Host = req.URL.Host, dest.Host
		res, err := transport.RoundTrip(r)
		if res != nil {
			res.Request = req
		}
		return res, err
	})}
}

func TestDirectPluginLinks(t *testing.T) {
	for _, tc := range []struct{ link, want, name, mime string }{
		{"https://plugins.example/notes.JSON#ignored", "plugins.example/notes.JSON", "notes.JSON", "application/json"},
		{"https://plugins.example/download", "plugins.example/download", "plugin.yaml", "application/yaml; charset=utf-8"},
		{"https://plugins.example:443/editor", "plugins.example/editor", "plugin.json", "application/json"},
		{"https://plugins.example/executable", "plugins.example/executable", "plugin.wasm", "application/wasm"},
		{"https://github.com/team/tools/blob/main/dist/rule.yml?raw=true", "raw.githubusercontent.com/team/tools/main/dist/rule.yml", "rule.yml", "text/plain"},
		{"https://github.com/team/tools/raw/abc/tool.wasm", "raw.githubusercontent.com/team/tools/abc/tool.wasm", "tool.wasm", "application/octet-stream"},
		{"https://raw.githubusercontent.com/team/tools/master/notes.json", "raw.githubusercontent.com/team/tools/master/notes.json", "notes.json", "text/plain"},
	} {
		t.Run(tc.link, func(t *testing.T) {
			client := fixture(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" || r.Host+r.URL.RequestURI() != tc.want {
					t.Errorf("request %v %v %v", r.Method, r.Host, r.URL)
				}
				w.Header().Set("Content-Type", tc.mime)
				io.WriteString(w, "data")
			})
			s, err := client.Resolve(t.Context(), tc.link)
			if err != nil || len(s.Assets) != 1 {
				t.Fatal(s, err)
			}
			f, err := client.Download(t.Context(), s, s.Assets[0].Name)
			if err != nil || !f.Source.Valid() || f.Name != tc.name || string(f.Data) != "data" || f.Source.DigestVerified ||
				f.Source.UpdateURL() != f.Source.URL || strings.ContainsAny(f.Source.URL, "?#") ||
				f.Source.DeliveryHost != strings.Split(tc.want, "/")[0] {
				t.Fatal(f, err)
			}
		})
	}
}

func TestPublishedGitHubLinks(t *testing.T) {
	const repo = "https://github.com/team/tools"
	for _, tc := range []struct {
		path, endpoint string
		count          int
	}{
		{"", "latest", 2}, {".git", "latest", 2}, {"/releases", "latest", 2}, {"/releases/latest", "latest", 2},
		{"/releases/tag/v3.1", "tags/v3.1", 2}, {"/releases/download/v3.1/tools.wasm", "tags/v3.1", 1},
		{"/releases/latest/download/tools.wasm", "latest", 1},
	} {
		t.Run(tc.path, func(t *testing.T) {
			var calls atomic.Int32
			client := fixture(t, func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" || r.Referer() != "" {
					t.Error("sent private headers")
				}
				switch r.Host + r.URL.Path {
				case "api.github.com/repos/team/tools/releases/" + tc.endpoint:
					if r.Header.Get("Accept") != "application/vnd.github+json" {
						t.Error("missing API accept header")
					}
					fmt.Fprintf(w, `{"tag_name":"v3.1","assets":[
						{"id":11,"name":"tools.wasm","size":4,"state":"uploaded","digest":"sha256:%x","browser_download_url":"https://ignored.example/"},
						{"id":12,"name":"rule.yml","size":1024,"state":"uploaded"},
						{"id":13,"name":"tool.wasm","size":65537,"state":"uploaded"},
						{"id":14,"name":"src.zip","size":4,"state":"uploaded"},
						{"id":15,"name":"notes.json","size":4,"state":"starter"}]}`, sha256.Sum256([]byte("wasm")))
				case "api.github.com/repos/team/tools/releases/assets/11":
					if r.Header.Get("Accept") != "application/octet-stream" {
						t.Error("missing binary accept header")
					}
					http.SetCookie(w, &http.Cookie{Name: "cookie", Value: "secret"})
					http.Redirect(w, r, "https://assets.example/cdn?temporary=private", http.StatusFound)
				case "assets.example/cdn":
					io.WriteString(w, "wasm")
				default:
					t.Errorf("unexpected %s %s", r.Host, r.URL)
				}
			})
			s, err := client.Resolve(t.Context(), repo+tc.path)
			if err != nil || len(s.Assets) != tc.count || calls.Load() != 1 {
				t.Fatal(s, calls.Load(), err)
			}
			if _, err := client.Download(t.Context(), s, "unknown.json"); err == nil {
				t.Fatal("accepted unknown selection")
			}
			f, err := client.Download(t.Context(), s, "tools.wasm")
			if err != nil || string(f.Data) != "wasm" || !f.Source.Valid() || !f.Source.DigestVerified ||
				f.Source.DeliveryHost != "assets.example" || f.Source.URL != repo+"/releases/tag/v3.1" ||
				f.Source.UpdateURL() != repo || f.Source.Version("123") != "v3.1" || calls.Load() != 3 {
				t.Fatal(f, calls.Load(), err)
			}
		})
	}
}

func TestInvalidPublishedReleases(t *testing.T) {
	for _, body := range []string{
		`{}`, `{"tag_name":"v1","draft":true}`, `{"tag_name":"v1","prerelease":true}`,
		`{"tag_name":"v1","assets":[]}`, `{"tag_name":"../other","assets":[]}`,
		`{"tag_name":"v1","assets":[{"id":1,"name":"plugin.zip","size":4,"state":"uploaded"}]}`,
		`{"tag_name":"v1","assets":[{"id":1,"name":"p.wasm","size":4,"state":"uploaded"},{"id":2,"name":"p.wasm","size":4,"state":"uploaded"}]}`,
	} {
		client := fixture(t, func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, body) })
		if _, err := client.Resolve(t.Context(), "https://github.com/org/repo"); err == nil {
			t.Fatal(body)
		}
	}
	for _, spec := range []struct {
		size   int
		digest string
	}{
		{8, ""}, {4, "wrong"}, {4, "sha256:" + strings.Repeat("0", 64)},
	} {
		client := fixture(t, func(w http.ResponseWriter, r *http.Request) {
			if strings.HasSuffix(r.URL.Path, "/latest") {
				fmt.Fprintf(w, `{"tag_name":"v1","assets":[{"id":1,"name":"p.wasm","size":%d,"state":"uploaded","digest":"%s"}]}`, spec.size, spec.digest)
			} else {
				io.WriteString(w, "wasm")
			}
		})
		s, err := client.Resolve(t.Context(), "https://github.com/org/repo")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := client.Download(t.Context(), s, s.Assets[0].Name); err == nil {
			t.Fatal("checksum/length mismatch accepted")
		}
	}
}

func TestGitHubReleaseAvailability(t *testing.T) {
	for _, tc := range []struct {
		status int
		want   string
	}{
		{http.StatusNotFound, "no public GitHub release"},
		{http.StatusForbidden, "public request limit"},
		{http.StatusTooManyRequests, "public request limit"},
		{http.StatusFound, "public HTTPS"},
	} {
		client := fixture(t, func(w http.ResponseWriter, r *http.Request) {
			if r.Host != "api.github.com" {
				t.Errorf("followed a metadata redirect to %q", r.Host)
			}
			if tc.status == http.StatusFound {
				http.Redirect(w, r, "https://other.example/data?temporary=private", tc.status)
				return
			}
			http.Error(w, "private", tc.status)
		})
		_, err := client.Resolve(t.Context(), "https://github.com/team/tools")
		if err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), "private") {
			t.Errorf("status %d gave %v", tc.status, err)
		}
	}
}

func TestSavedPluginOrigins(t *testing.T) {
	good := Source{URL: "https://plugins.example/name.wasm", DeliveryHost: "plugins.example"}
	if !good.Valid() || good.Version("1234567890abcdef") != "SHA 1234567890ab" {
		t.Fatal(good)
	}
	for _, invalid := range []Source{
		{URL: good.URL, DigestVerified: true},
		{URL: good.URL, Tag: "v1.0"},
		{URL: good.URL, DeliveryHost: "assets.example/path?token=value"},
		{URL: good.URL + "?token=value"},
		{URL: "https://github.com/team/repo/releases/tag/v1", Repository: "someone/else", Tag: "v1"},
		{URL: "https://github.com/team/repo/releases/tag/v1", Repository: "team/repo", Tag: "v2"},
	} {
		if invalid.Valid() {
			t.Fatal("accepted invalid stored origin")
		}
	}
}

func TestPluginLinkValidation(t *testing.T) {
	for _, raw := range []string{
		"http://plugins.example/p.json", "file:///p.wasm", "ssh://github.com/a/repo", "git@example.com:team/repo.git",
		"https://user:private@plugins.example/p.json", "https://plugins.example/p.json?key=private",
		"https://localhost/p.json", "https://local.localhost./p.wasm", "https://127.0.0.1/p.json", "https://[::1]/p.json",
		"https://10.1.1.1/p.json", "https://[::ffff:192.168.0.12]/p.json", "https://169.254.169.254", "https://[fd00::1]/p.wasm",
		"https://github.com/org/repo/tree/main", "https://github.com/org/repo/blob/main/main.go",
		"https://github.com/org/repo/releases/download/v1/source.tar.gz", "https://github.com/org/...git",
		"https://plugins.example/program.dmg", "https://plugins.example/hide%0A.html",
	} {
		if _, err := parse(raw); err == nil || strings.Contains(err.Error(), "private") {
			t.Errorf("unexpected result for %q: %v", raw, err)
		}
	}
	for _, address := range []string{"127.0.0.1", "0.0.0.0", "::1", "100.64.0.1", "172.20.10.3", "192.168.1.8", "192.0.2.1",
		"::ffff:169.254.0.1", "fc00::1", "fe80::1", "224.0.0.1", "2001:db8::1"} {
		if public(netip.MustParseAddr(address)) {
			t.Error(address)
		}
	}
	if !public(netip.MustParseAddr("1.1.1.1")) {
		t.Error("public IP blocked")
	}
	if conn, err := newTransport().DialContext(t.Context(), "tcp", "127.0.0.1:443"); err == nil {
		conn.Close()
		t.Fatal("dial permitted a loopback destination")
	} else if !strings.Contains(err.Error(), "public plugin hosts") {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := (Client{}).get(ctx, "https://plugins.example/a.json", "*/*", MaxBytes); err == nil {
		t.Error("canceled request succeeded")
	}
}

func TestPluginDownloadLimits(t *testing.T) {
	for _, tc := range []struct{ kind, want string }{
		{"downgrade", "HTTPS"}, {"local", "HTTPS"}, {"redirect", "HTTPS"}, {"html", "web page"},
		{"status", "HTTP 500"}, {"large", "64 KiB"}, {"chunked", "64 KiB"},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			client := fixture(t, func(w http.ResponseWriter, r *http.Request) {
				switch tc.kind {
				case "downgrade":
					http.Redirect(w, r, "http://example.com/a?private", 302)
				case "local":
					http.Redirect(w, r, "https://127.0.0.1/a?private", 302)
				case "redirect":
					http.Redirect(w, r, "https://plugins.example/a?private", 302)
				case "html":
					w.Header().Set("Content-Type", "text/html")
					io.WriteString(w, "private")
				case "status":
					http.Error(w, "private", 500)
				case "large", "chunked":
					if tc.kind == "large" {
						w.Header().Set("Content-Length", "65537")
					} else {
						w.(http.Flusher).Flush()
					}
					io.WriteString(w, strings.Repeat("x", MaxBytes+1))
				}
			})
			s, err := client.Resolve(t.Context(), "https://plugins.example/a.json")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := client.Download(t.Context(), s, "a.json"); err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), "private") {
				t.Fatal(err)
			}
		})
	}
}

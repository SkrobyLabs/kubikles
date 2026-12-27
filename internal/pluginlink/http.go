// Package pluginlink resolves links to ready-to-install plugin artifacts.
// It never checks out a repository, extracts archives or runs a build.
package pluginlink

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"syscall"
	"time"
)

const (
	MaxBytes        = 64 << 10
	maxReleaseBytes = 1 << 20
	githubMetadata  = "application/vnd.github+json"
)

// These special-use networks can pass IsGlobalUnicast and IsPrivate.
var specialNetworks = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001:db8::/32"),
}

// Check the actual address being connected to, including after DNS resolution
// and redirects. The native bridge only needs to read public HTTPS resources.
func public(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.Zone() != "" {
		return false
	}
	for _, network := range specialNetworks {
		if network.Contains(ip) {
			return false
		}
	}
	return true
}

func checkDestination(u *url.URL) error {
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if u.Scheme != "https" || u.Opaque != "" || host == "" || u.User != nil || strings.Contains(host, "%") {
		return errors.New("use a public HTTPS link without credentials")
	}
	ip, err := netip.ParseAddr(host)
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || (err == nil && !public(ip)) {
		return errors.New("use a public HTTPS link. For a local file, choose Advanced")
	}
	return nil
}

func newTransport() *http.Transport {
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	dialer.ControlContext = func(_ context.Context, _, address string, _ syscall.RawConn) error {
		target, err := netip.ParseAddrPort(address)
		if err != nil || !public(target.Addr()) {
			return errors.New("only public plugin hosts are supported")
		}
		return nil
	}
	return &http.Transport{
		DialContext:            dialer.DialContext,
		TLSHandshakeTimeout:    5 * time.Second,
		ResponseHeaderTimeout:  10 * time.Second,
		MaxResponseHeaderBytes: 32 << 10,
		DisableKeepAlives:      true,
	}
}

var transport = newTransport()

// Client uses its own transport, with no ambient proxy, cookie jar or Git
// credentials. Tests inject a loopback TLS transport at this boundary.
type Client struct {
	Transport http.RoundTripper
}

type response struct {
	data      []byte
	host      string
	mediaType string
}

func (c Client) get(ctx context.Context, address, accept string, limit int64) (response, error) {
	var empty response
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return empty, errors.New("invalid plugin URL")
	}
	if err := checkDestination(req.URL); err != nil {
		return empty, err
	}
	req.Header.Set("User-Agent", "Kubikles-Plugins")
	req.Header.Set("Accept", accept)
	client := http.Client{Transport: c.Transport, Timeout: 15 * time.Second}
	if client.Transport == nil {
		client.Transport = transport
	}
	client.CheckRedirect = func(next *http.Request, via []*http.Request) error {
		if len(via) >= 5 {
			return errors.New("too many redirects")
		}
		next.Header.Del("Referer")
		if accept == githubMetadata && next.URL.Host != "api.github.com" {
			return errors.New("release information must come from GitHub")
		}
		return checkDestination(next.URL)
	}
	resp, err := client.Do(req)
	if err != nil {
		// Redirect URLs can carry short-lived download credentials. Never
		// include the request, response headers or remote error body in logs.
		if errors.Is(err, context.DeadlineExceeded) {
			return empty, errors.New("the plugin download timed out. Try again")
		}
		return empty, errors.New("could not reach a public HTTPS download. Check the link and connection")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		if resp.StatusCode == http.StatusNotFound && accept == githubMetadata {
			return empty, errors.New("no public GitHub release found. Paste a published release or a link to a ready-to-use plugin file")
		}
		if (resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusTooManyRequests) && req.URL.Host == "api.github.com" {
			return empty, errors.New("GitHub denied access or reached its public request limit. Try again later or use a direct file link")
		}
		return empty, fmt.Errorf("download failed (HTTP %d). Check that the file is public", resp.StatusCode)
	}
	if resp.ContentLength > limit {
		return empty, fmt.Errorf("download exceeds %d KiB", limit/1024)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(data) == 0 {
		return empty, errors.New("the download was empty or incomplete")
	}
	if int64(len(data)) > limit {
		return empty, fmt.Errorf("download exceeds %d KiB", limit/1024)
	}
	mediaType, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if mediaType == "text/html" {
		return empty, errors.New("this link opened a web page. Use a plugin file or a GitHub release")
	}
	host := req.URL.Host
	if resp.Request != nil && resp.Request.URL != nil {
		host = resp.Request.URL.Host
	}
	return response{data, host, mediaType}, nil
}

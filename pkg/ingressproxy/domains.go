// Package ingressproxy routes local ingress traffic to context-specific forwards.
package ingressproxy

import (
	"fmt"
	"net"
	"sort"
	"strings"

	"golang.org/x/net/publicsuffix"
)

// Route assigns DNS suffixes to a single forwarding session. Domains include
// their apex and all descendants. Backends must be numeric loopback TCP addresses.
type Route struct {
	ID           string
	Domains      []string
	HTTPBackend  string
	HTTPSBackend string
}

// NormalizeDomains validates, deduplicates, and sorts suffixes. Wildcard notation
// is accepted as a convenience; every entry represents a suffix, not an Ingress
// resource's exact-host or single-label wildcard matching rule.
func NormalizeDomains(domains []string) ([]string, error) {
	seen := make(map[string]bool, len(domains))
	result := make([]string, 0, len(domains))
	for _, input := range domains {
		domain := normalizeSuffix(input)
		if !validHostname(domain) || !strings.Contains(domain, ".") || net.ParseIP(domain) != nil {
			return nil, fmt.Errorf("invalid DNS suffix %q", input)
		}
		suffix, _ := publicsuffix.PublicSuffix(domain)
		if suffix == domain {
			return nil, fmt.Errorf("DNS suffix %q is a public suffix", input)
		}
		if !seen[domain] {
			seen[domain] = true
			result = append(result, domain)
		}
	}
	sort.Strings(result)
	return result, nil
}

func normalizeSuffix(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	value = strings.TrimPrefix(value, "*.")
	return strings.TrimSuffix(value, ".")
}

func validHostname(host string) bool {
	if len(host) == 0 || len(host) > 253 {
		return false
	}
	for _, label := range strings.Split(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range label {
			if c != '-' && (c < 'a' || c > 'z') && (c < '0' || c > '9') {
				return false
			}
		}
	}
	return true
}

func matchesDomain(host, domain string) bool {
	return host == domain || strings.HasSuffix(host, "."+domain)
}

// DomainsOverlap reports whether two suffixes claim any of the same names.
func DomainsOverlap(a, b string) bool {
	a, b = normalizeSuffix(a), normalizeSuffix(b)
	return a != "" && b != "" && (matchesDomain(a, b) || matchesDomain(b, a))
}

func requestHostname(host string) string {
	if name, _, err := net.SplitHostPort(host); err == nil {
		host = name
	}
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	if !validHostname(host) {
		return ""
	}
	return host
}

func validateBackend(address string) error {
	if address == "" {
		return nil
	}
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return fmt.Errorf("invalid backend %q: %w", address, err)
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("backend %q must use a numeric loopback address", address)
	}
	if port == "" {
		return fmt.Errorf("backend %q requires a TCP port", address)
	}
	n := 0
	for _, c := range port {
		if c < '0' || c > '9' {
			return fmt.Errorf("backend %q requires a numeric TCP port", address)
		}
		n = n*10 + int(c-'0')
		if n > 65535 {
			return fmt.Errorf("backend %q has an invalid TCP port", address)
		}
	}
	if n == 0 {
		return fmt.Errorf("backend %q has an invalid TCP port", address)
	}
	return nil
}

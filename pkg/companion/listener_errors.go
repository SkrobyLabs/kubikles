package companion

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"syscall"
)

// Use the socket error from this startup attempt, not cached address discovery:
// VPN interfaces can disappear after the certificate has been configured.
func explainListenerError(address string, err error) error {
	host, port, _ := net.SplitHostPort(address)
	switch {
	case errors.Is(err, syscall.EADDRNOTAVAIL):
		hint := "Reconnect the network or VPN that provides this address, then retry."
		if ip, parseErr := netip.ParseAddr(host); parseErr == nil &&
			(netip.MustParsePrefix("100.64.0.0/10").Contains(ip) || netip.MustParsePrefix("fd7a:115c:a1e0::/48").Contains(ip)) {
			hint = "If this is your Tailscale address, start or reconnect Tailscale, then retry. Otherwise reconnect the network or VPN that provides it."
		}
		return fmt.Errorf("the configured address %s is not available on this computer; its network interface may be disconnected. %s To use a different address, return to Manage certificate. Details: %w", host, hint, err)
	case errors.Is(err, syscall.EADDRINUSE):
		return fmt.Errorf("companion cannot listen on %s because port %s is already in use. Stop the other listener and retry. Details: %w", address, port, err)
	case errors.Is(err, syscall.EACCES):
		return fmt.Errorf("companion does not have permission to listen on %s. Check local network permissions or use a permitted port in Manage certificate. Details: %w", address, err)
	default:
		return fmt.Errorf("unable to bind companion listener at %s: %w", address, err)
	}
}

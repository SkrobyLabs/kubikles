package companion

import (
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
	case listenerErrorIs(err, syscall.EADDRNOTAVAIL):
		hint := "Reconnect the network or VPN that provides this address, then retry."
		if ip, parseErr := netip.ParseAddr(host); parseErr == nil &&
			(netip.MustParsePrefix("100.64.0.0/10").Contains(ip) || netip.MustParsePrefix("fd7a:115c:a1e0::/48").Contains(ip)) {
			hint = "If this is your Tailscale address, start or reconnect Tailscale, then retry. Otherwise, reconnect the network or VPN that provides it."
		}
		return fmt.Errorf("The configured address %s is unavailable.\n\nIts network interface may be disconnected. %s\n\nTo use a different address, return to Manage certificate.\n\nDetails: %w", host, hint, err)
	case listenerErrorIs(err, syscall.EADDRINUSE):
		return fmt.Errorf("Port %s is already in use.\n\nStop the other listener using %s, then retry.\n\nDetails: %w", port, address, err)
	case listenerErrorIs(err, syscall.EACCES):
		return fmt.Errorf("Companion does not have permission to listen on %s.\n\nCheck local network permissions or use a permitted port in Manage certificate.\n\nDetails: %w", address, err)
	default:
		return fmt.Errorf("Unable to start the companion listener at %s.\n\nDetails: %w", address, err)
	}
}

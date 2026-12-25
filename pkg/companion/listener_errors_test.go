package companion

import (
	"errors"
	"net"
	"os"
	"strings"
	"syscall"
	"testing"
)

func TestExplainListenerError(t *testing.T) {
	for _, tc := range []struct {
		name, address, want string
		cause               error
	}{
		{"tailscale offline", "100.64.85.70:8443", "start or reconnect Tailscale", syscall.EADDRNOTAVAIL},
		{"tailscale ipv6 offline", "[fd7a:115c:a1e0::1]:8443", "start or reconnect Tailscale", syscall.EADDRNOTAVAIL},
		{"outside tailscale range", "100.128.0.1:8443", "Reconnect the network or VPN", syscall.EADDRNOTAVAIL},
		{"below tailscale range", "100.63.255.255:8443", "Reconnect the network or VPN", syscall.EADDRNOTAVAIL},
		{"lan disconnected", "192.168.1.20:8443", "Reconnect the network or VPN", syscall.EADDRNOTAVAIL},
		{"port occupied", "0.0.0.0:8443", "Port 8443 is already in use", syscall.EADDRINUSE},
		{"permission denied", "0.0.0.0:443", "does not have permission", syscall.EACCES},
		{"other failure", "0.0.0.0:8443", "unexpected failure", errors.New("unexpected failure")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			wrapped := &net.OpError{Op: "listen", Net: "tcp", Err: &os.SyscallError{Syscall: "bind", Err: tc.cause}}
			got := explainListenerError(tc.address, wrapped)
			if !strings.Contains(got.Error(), tc.want) || !errors.Is(got, tc.cause) {
				t.Fatalf("unexpected diagnostic: %v", got)
			}
			if tc.want == "Reconnect the network or VPN" && strings.Contains(got.Error(), "Tailscale") {
				t.Fatalf("unrelated LAN error suggests Tailscale: %v", got)
			}
		})
	}
}

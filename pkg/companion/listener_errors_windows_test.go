package companion

import (
	"errors"
	"net"
	"os"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func TestWindowsListenerGuidance(t *testing.T) {
	for cause, want := range map[error]string{
		windows.WSAEADDRINUSE:    "Port 8443 is already in use",
		windows.WSAEADDRNOTAVAIL: "Reconnect the network",
		windows.WSAEACCES:        "does not have permission",
	} {
		wrapped := &net.OpError{Op: "listen", Net: "tcp", Err: &os.SyscallError{Syscall: "bind", Err: cause}}
		got := explainListenerError("192.168.1.15:8443", wrapped)
		if !strings.Contains(got.Error(), want) || !errors.Is(got, cause) {
			t.Fatalf("unexpected Windows guidance: %v", got)
		}
	}
}

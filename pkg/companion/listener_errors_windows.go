package companion

import (
	"errors"
	"syscall"

	"golang.org/x/sys/windows"
)

// Go's portable EADDR* values differ from the Winsock codes returned by
// Windows bind. Keep the original error intact for the details disclosure.
func listenerErrorIs(err error, target syscall.Errno) bool {
	if errors.Is(err, target) {
		return true
	}
	switch target {
	case syscall.EADDRNOTAVAIL:
		return errors.Is(err, windows.WSAEADDRNOTAVAIL)
	case syscall.EADDRINUSE:
		return errors.Is(err, windows.WSAEADDRINUSE)
	case syscall.EACCES:
		return errors.Is(err, windows.WSAEACCES)
	}
	return false
}

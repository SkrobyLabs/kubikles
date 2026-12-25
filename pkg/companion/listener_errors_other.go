//go:build !windows

package companion

import (
	"errors"
	"syscall"
)

func listenerErrorIs(err error, target syscall.Errno) bool {
	return errors.Is(err, target)
}

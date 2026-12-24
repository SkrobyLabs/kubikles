//go:build darwin

package ingressnet

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

func Supported() (bool, string) { return true, "" }

type darwinResolver struct {
	lock *os.File
}

func newPlatformResolver() resolver { return &darwinResolver{} }

func (r *darwinResolver) Acquire() error {
	if r.lock != nil {
		return nil
	}
	configDir, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	dir := filepath.Join(configDir, "kubikles")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	file, err := os.OpenFile(filepath.Join(dir, "ingress-network.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = file.Close()
		return fmt.Errorf("another Kubikles process owns ingress forwarding: %w", err)
	}
	r.lock = file
	return nil
}

func (r *darwinResolver) Apply(domains []string, port int) error {
	marker := fmt.Sprintf("# kubikles-ingress-v1 owner=%d\n", os.Getuid())
	changes, err := planResolvers("/etc/resolver", marker, domains, port)
	if err != nil || len(changes) == 0 {
		return err
	}
	script := resolverScript("/etc/resolver", changes)
	// Use a clean root shell environment, and embed the script as a properly
	// quoted argument. The AppleScript string itself has a separate escaping
	// layer; no hostname is ever evaluated as shell or AppleScript code.
	command := "/usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin /bin/sh -c " + shellQuote(script)
	appleScript := "do shell script " + strconv.Quote(command) + " with administrator privileges"
	output, err := exec.Command("/usr/bin/osascript", "-e", appleScript).CombinedOutput()
	if err != nil {
		return fmt.Errorf("macOS DNS setup was cancelled or failed: %w: %s", err, strings.TrimSpace(string(output)))
	}
	// Cache flushing is best effort; resolver changes are the authoritative
	// state. Short DNS TTLs bound stale answers in compliant clients.
	_ = exec.Command("/usr/bin/dscacheutil", "-flushcache").Run()
	return nil
}

func (r *darwinResolver) Release() error {
	if r.lock == nil {
		return nil
	}
	err := r.lock.Close() // closing releases flock, including after a crash
	r.lock = nil
	return err
}

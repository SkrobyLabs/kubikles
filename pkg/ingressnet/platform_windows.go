package ingressnet

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/windows"
)

func powerShellPath() (string, error) {
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(system, "WindowsPowerShell", "v1.0")
	exe := filepath.Join(dir, "powershell.exe")
	for _, path := range []string{exe, filepath.Join(dir, "Modules", "DnsClient", "DnsClient.psd1")} {
		if _, err := os.Stat(path); err != nil {
			return "", err
		}
	}
	return exe, nil
}

func Supported() (bool, string) {
	if _, err := powerShellPath(); err != nil {
		return false, "Wildcard ingress forwarding needs Windows PowerShell and the Windows DNS Client module."
	}
	return true, ""
}

type windowsResolver struct {
	lock windows.Handle
}

func newPlatformResolver() resolver { return &windowsResolver{} }

func (r *windowsResolver) Acquire() error {
	if r.lock != 0 {
		return nil
	}
	// NRPT is machine-wide. A named handle, rather than goroutine/thread
	// ownership of a mutex, also releases the reservation after a crash.
	name, err := windows.UTF16PtrFromString("Global\\Kubikles-Ingress-DNS-v1")
	if err != nil {
		return err
	}
	handle, err := windows.CreateMutex(nil, false, name)
	if err != nil {
		if handle != 0 {
			_ = windows.CloseHandle(handle)
		}
		return fmt.Errorf("cannot reserve Windows ingress DNS. Check for another running Kubikles instance: %w", err)
	}
	r.lock = handle
	return nil
}

func (r *windowsResolver) Release() error {
	if r.lock == 0 {
		return nil
	}
	err := windows.CloseHandle(r.lock)
	r.lock = 0
	return err
}

func (r *windowsResolver) Apply(domains []string, port int) error {
	if r.lock == 0 {
		return errors.New("Windows DNS is not reserved")
	}
	exe, err := powerShellPath()
	if err != nil {
		return err
	}
	token := windows.GetCurrentProcessToken()
	user, err := token.GetTokenUser()
	if err != nil {
		return err
	}
	run := func(command string) (int, string, error) {
		cmd := exec.Command(exe, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command)
		cmd.Dir = filepath.Dir(exe)
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
		output, err := cmd.CombinedOutput()
		if err != nil && cmd.ProcessState == nil {
			return -1, "", fmt.Errorf("launch Windows PowerShell: %w", err)
		}
		return cmd.ProcessState.ExitCode(), string(output), nil
	}
	return applyNRPT(user.User.Sid.String(), domains, port, token.IsElevated(), run)
}

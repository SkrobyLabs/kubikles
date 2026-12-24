//go:build !windows

package companion

import (
	"errors"
	"os"
)

func trustConfigDir() (string, error) { return os.UserConfigDir() }

func makeTrustDirectory(path string) error { return os.Mkdir(path, 0700) }

func checkTrustDirectory(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm()&0077 != 0 {
		return errors.New("companion trust store has unsafe permissions. Restore owner-only access before continuing")
	}
	return nil
}

func openTrustFile(path string, create bool) (*os.File, error) {
	if create {
		return os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	}
	before, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !before.Mode().IsRegular() || before.Mode().Perm()&0077 != 0 {
		return nil, errors.New("unsafe companion trust material")
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	if info, err := file.Stat(); err != nil || !os.SameFile(before, info) || info.Mode().Perm()&0077 != 0 {
		_ = file.Close()
		return nil, errors.New("companion trust file changed while opening")
	}
	return file, nil
}

// Preserve the existing owner-only POSIX PEM format.
func protectTrustKey(_ string, pem []byte) ([]byte, error)   { return pem, nil }
func unprotectTrustKey(_ string, pem []byte) ([]byte, error) { return pem, nil }

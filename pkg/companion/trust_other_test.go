//go:build !windows

package companion

import (
	"os"
	"path/filepath"
	"testing"
)

func TestTrustStoreRejectsSharedMaterial(t *testing.T) {
	store := NewTrustStore(filepath.Join(t.TempDir(), "trust"))
	if _, err := store.Prepare("192.168.50.10"); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(store.dir, rootKeyFile), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Metadata(); err == nil {
		t.Fatal("insecure root key was accepted")
	}
	if err := os.Chmod(store.dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := store.Reset(); err == nil {
		t.Fatal("shared directory was reset")
	}
}

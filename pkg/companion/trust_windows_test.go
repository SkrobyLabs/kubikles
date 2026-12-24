package companion

import (
	"bytes"
	"encoding/pem"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func TestWindowsTrustKeysRequireUserProtection(t *testing.T) {
	store := NewTrustStore(filepath.Join(t.TempDir(), "trust"))
	if _, err := store.Prepare("phone.example"); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{rootKeyFile, leafKeyFile} {
		path := filepath.Join(store.dir, name)
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		block, _ := pem.Decode(raw)
		if block == nil || block.Type != protectedPEMType || bytes.Contains(raw, []byte("BEGIN PRIVATE KEY")) {
			t.Fatalf("%s is not protected", name)
		}
		plain, err := store.readPrivate(name)
		if err != nil || !bytes.HasPrefix(plain, []byte("-----BEGIN PRIVATE KEY-----")) {
			t.Fatalf("%s did not round trip: %v", name, err)
		}
		if _, err := unprotectTrustKey(name, plain); err == nil {
			t.Fatal("plaintext fallback was accepted")
		}
		clear(plain)
		if _, err := unprotectTrustKey("other-purpose", raw); err == nil {
			t.Fatal("another key role was accepted")
		}
		block.Bytes[len(block.Bytes)/2] ^= 1
		if _, err := unprotectTrustKey(name, pem.EncodeToMemory(block)); err == nil {
			t.Fatal("damaged key was accepted")
		}
	}
	if _, err := store.tlsCertificate("phone.example"); err != nil {
		t.Fatal(err)
	}
	if err := store.Reset(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(store.dir); !os.IsNotExist(err) {
		t.Fatalf("private directory survived reset: %v", err)
	}
}

func TestWindowsTrustRefusesSharedACLAndHardLinks(t *testing.T) {
	parent := t.TempDir()
	store := NewTrustStore(filepath.Join(parent, "trust"))
	if _, err := store.Prepare("phone.example"); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(store.dir, rootKeyFile)
	alias := filepath.Join(parent, "linked-key")
	if err := os.Link(path, alias); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Metadata(); err == nil {
		t.Fatal("accepted key with a second link")
	}
	if err := os.Remove(alias); err != nil {
		t.Fatal(err)
	}
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	// A descriptor that also grants SYSTEM read access is not the descriptor
	// used by this app. A broader ACL must fail even with a valid DPAPI blob.
	sd, err := windows.SecurityDescriptorFromString("D:P(A;;FA;;;" + user.User.Sid.String() + ")(A;;FR;;;SY)")
	if err != nil {
		t.Fatal(err)
	}
	acl, _, err := sd.DACL()
	if err != nil {
		t.Fatal(err)
	}
	for _, object := range []string{path, store.dir} {
		if err := windows.SetNamedSecurityInfo(object, windows.SE_FILE_OBJECT,
			windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, acl, nil); err != nil {
			t.Fatal(err)
		}
		if _, err := store.Metadata(); err == nil {
			t.Fatalf("accepted wider permissions on %s", object)
		}
	}
	if err := store.Reset(); err == nil {
		t.Fatal("reset shared directory")
	}
}

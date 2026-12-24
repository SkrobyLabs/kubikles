package companion

import (
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"encoding/xml"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestTrustStoreReusesRootAndIssuesBoundedLeaf(t *testing.T) {
	store := NewTrustStore(filepath.Join(t.TempDir(), "trust"))
	first, err := store.Prepare("192.168.50.10")
	if err != nil {
		t.Fatal(err)
	}
	if first.Fingerprint == "" || first.LeafHost != "192.168.50.10" {
		t.Fatalf("unsafe metadata: %#v", first)
	}
	second, err := store.Prepare("phone.example")
	if err != nil {
		t.Fatal(err)
	}
	if second.Fingerprint != first.Fingerprint {
		t.Fatal("changing leaf host changed root")
	}
	rootPEM, err := os.ReadFile(filepath.Join(store.dir, rootCertificateFile))
	if err != nil {
		t.Fatal(err)
	}
	rootBlock, _ := pem.Decode(rootPEM)
	root, err := x509.ParseCertificate(rootBlock.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	leafPEM, err := os.ReadFile(filepath.Join(store.dir, leafCertificateFile))
	if err != nil {
		t.Fatal(err)
	}
	leafBlock, _ := pem.Decode(leafPEM)
	leaf, err := x509.ParseCertificate(leafBlock.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(root)
	if _, err := leaf.Verify(x509.VerifyOptions{DNSName: "phone.example", Roots: pool, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}); err != nil {
		t.Fatalf("trusted leaf: %v", err)
	}
	if _, err := leaf.Verify(x509.VerifyOptions{DNSName: "other.example", Roots: pool, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}); err == nil {
		t.Fatal("leaf matched another host")
	}
	if !root.IsCA || root.MaxPathLen != 0 || leaf.IsCA || leaf.NotAfter.After(root.NotAfter) || leaf.NotAfter.After(time.Now().Add(91*24*time.Hour)) {
		t.Fatalf("unexpected certificate bounds: root=%+v leaf=%+v", root, leaf)
	}
	if _, err := store.Prepare("phone.example"); err != nil {
		t.Fatal(err)
	}
}

func TestTrustStoreExportsOnlyPublicRoot(t *testing.T) {
	store := NewTrustStore(filepath.Join(t.TempDir(), "trust"))
	if _, err := store.Prepare("192.168.50.10"); err != nil {
		t.Fatal(err)
	}
	der, err := store.Export("cer")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := x509.ParseCertificate(der); err != nil {
		t.Fatal(err)
	}
	profile, err := store.Export("mobileconfig")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(profile), "com.apple.security.root") != 1 || strings.Contains(string(profile), "PRIVATE KEY") || strings.Contains(string(profile), "pair=") {
		t.Fatalf("unsafe profile: %s", profile)
	}
	if !strings.Contains(string(profile), base64.StdEncoding.EncodeToString(der)) {
		t.Fatal("profile does not contain exact root DER")
	}
	if _, err := store.Export("key"); err == nil {
		t.Fatal("invalid export format succeeded")
	}
}

func TestMobileConfigHasDistinctStableProfileAndRootUUIDs(t *testing.T) {
	root := &x509.Certificate{Raw: []byte("first public certificate")}
	root.Subject.CommonName = "Example <Root> & friends"
	parse := func() [2]uuid.UUID {
		t.Helper()
		var profile struct {
			Profile []string `xml:"dict>string"`
			Root    []string `xml:"dict>array>dict>string"`
		}
		if err := xml.Unmarshal(mobileConfig(root), &profile); err != nil {
			t.Fatal(err)
		}
		if len(profile.Profile) != 4 || len(profile.Root) != 5 || profile.Root[1] != root.Subject.CommonName {
			t.Fatalf("unexpected exported payload: %+v", profile)
		}
		var ids [2]uuid.UUID
		for i, values := range [][]string{profile.Profile, profile.Root} {
			value := values[len(values)-1]
			id, err := uuid.Parse(value)
			if err != nil || id.String() != value || id.Version() != 5 {
				t.Fatalf("invalid payload UUID %q: %v", value, err)
			}
			ids[i] = id
		}
		if ids[0] == ids[1] {
			t.Fatal("certificate payload reuses the profile UUID")
		}
		return ids
	}
	first := parse()
	if first != parse() {
		t.Fatal("re-exporting the same certificate changed its identifiers")
	}
	root.Raw = []byte("replacement public certificate")
	if next := parse(); first[0] == next[0] || first[1] == next[1] {
		t.Fatal("replacing the root reused a previous identifier")
	}
}

func TestTrustStoreRejectsPartialCorruptExpiredAndEntropyFailedState(t *testing.T) {
	store := NewTrustStore(filepath.Join(t.TempDir(), "trust"))
	if _, err := store.Prepare("192.168.50.10"); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(store.dir, rootKeyFile)); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Prepare("192.168.50.10"); err == nil {
		t.Fatal("missing root key was replaced")
	}

	corrupt := NewTrustStore(filepath.Join(t.TempDir(), "trust"))
	if _, err := corrupt.Prepare("192.168.50.10"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(corrupt.dir, rootCertificateFile), []byte("not a certificate"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := corrupt.Metadata(); err == nil {
		t.Fatal("corrupt root certificate was accepted")
	}

	expired := NewTrustStore(filepath.Join(t.TempDir(), "trust"))
	if _, err := expired.Prepare("192.168.50.10"); err != nil {
		t.Fatal(err)
	}
	expired.now = func() time.Time { return time.Now().AddDate(6, 0, 0) }
	if _, err := expired.Prepare("192.168.50.10"); err == nil {
		t.Fatal("expired root was replaced")
	}

	failedEntropy := NewTrustStore(filepath.Join(t.TempDir(), "trust"))
	failedEntropy.entropy = failingEntropy{}
	if _, err := failedEntropy.Prepare("192.168.50.10"); err == nil {
		t.Fatal("entropy failure created root")
	}
	if _, err := os.Stat(failedEntropy.dir); !os.IsNotExist(err) {
		t.Fatalf("entropy failure published a trust directory: %v", err)
	}
	if _, err := os.Stat(filepath.Join(failedEntropy.dir, rootCertificateFile)); !os.IsNotExist(err) {
		t.Fatalf("failed entropy published root material: %v", err)
	}
}

func TestTrustStoreRejectsSymlinksAndPreservesRootAcrossWriteFailureAndRace(t *testing.T) {
	store := NewTrustStore(filepath.Join(t.TempDir(), "trust"))
	if _, err := store.Prepare("192.168.50.10"); err != nil {
		t.Fatal(err)
	}
	before, err := store.Metadata()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(store.dir, rootKeyFile)); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/tmp/not-a-key", filepath.Join(store.dir, rootKeyFile)); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if _, err := store.Metadata(); err == nil {
		t.Fatal("symlinked key was accepted")
	}

	// A failed leaf update must never replace the root identity.
	if err := os.Remove(filepath.Join(store.dir, rootKeyFile)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store.dir, rootKeyFile), []byte("broken"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Prepare("phone.example"); err == nil {
		t.Fatal("broken root permitted leaf update")
	}
	if before.Fingerprint == "" {
		t.Fatal("missing root fingerprint")
	}

	racingDir := filepath.Join(t.TempDir(), "trust")
	left, right := NewTrustStore(racingDir), NewTrustStore(racingDir)
	var wg sync.WaitGroup
	wg.Add(2)
	errs := make(chan error, 2)
	for _, candidate := range []*TrustStore{left, right} {
		go func(candidate *TrustStore) {
			defer wg.Done()
			_, err := candidate.Prepare("192.168.50.10")
			errs <- err
		}(candidate)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("concurrent initialization returned an error: %v", err)
		}
	}
	metadata, err := NewTrustStore(racingDir).Metadata()
	if err != nil || metadata.Fingerprint == "" {
		t.Fatalf("racing initialization did not leave one valid root: %#v, %v", metadata, err)
	}
	if next, err := NewTrustStore(racingDir).Prepare("192.168.50.10"); err != nil || next.Fingerprint != metadata.Fingerprint {
		t.Fatalf("race winner was overwritten: %#v, %v", next, err)
	}
}

func TestTrustStoreExportDestinationIsNeverPrivate(t *testing.T) {
	store := NewTrustStore(filepath.Join(t.TempDir(), "trust"))
	if !store.IsPrivatePath(filepath.Join(store.dir, "export.cer")) || store.IsPrivatePath(filepath.Join(t.TempDir(), "export.cer")) {
		t.Fatal("private export destination check is incorrect")
	}
}

type failingEntropy struct{}

func (failingEntropy) Read([]byte) (int, error) { return 0, os.ErrPermission }

func TestTrustStoreReopenPreservesCertificatesUntilExplicitReset(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "trust")
	store := NewTrustStore(dir)
	first, err := store.Prepare("kubikles.local")
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{}
	for _, name := range []string{rootCertificateFile, rootKeyFile, leafCertificateFile, leafKeyFile, leafHostFile} {
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		files[name] = string(data)
	}
	reopened := NewTrustStore(dir)
	metadata, err := reopened.Metadata()
	if err != nil {
		t.Fatal(err)
	}
	if metadata.Fingerprint != first.Fingerprint || metadata.LeafHost != "kubikles.local" {
		t.Fatalf("saved setup lost: %+v", metadata)
	}
	if _, err := reopened.Prepare(metadata.LeafHost); err != nil {
		t.Fatal(err)
	}
	if _, err := reopened.tlsCertificate(metadata.LeafHost); err != nil {
		t.Fatal(err)
	}
	for name, before := range files {
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if string(data) != before {
			t.Fatalf("reopening replaced %s", name)
		}
	}
	if err := reopened.Reset(); err != nil {
		t.Fatal(err)
	}
	replacement, err := reopened.Prepare("kubikles.local")
	if err != nil {
		t.Fatal(err)
	}
	if replacement.Fingerprint == first.Fingerprint {
		t.Fatal("explicit replacement retained old root")
	}
}

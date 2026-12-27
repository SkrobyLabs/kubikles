package companion

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
)

const (
	rootCertificateFile = "root-cert.pem"
	rootKeyFile         = "root-key.pem"
	leafCertificateFile = "leaf-cert.pem"
	leafKeyFile         = "leaf-key.pem"
	leafHostFile        = "leaf-host"
)

// TrustMetadata is safe to send to the desktop UI. It never contains a key,
// invitation, session, or path to private material.
type TrustMetadata struct {
	Label       string    `json:"label"`
	Fingerprint string    `json:"fingerprint"`
	ExpiresAt   time.Time `json:"expiresAt"`
	LeafHost    string    `json:"leafHost,omitempty"`
	LeafExpires time.Time `json:"leafExpires,omitempty"`
}

// TrustStore owns the private managed CA. Its zero value is not usable.
type TrustStore struct {
	dir     string
	now     func() time.Time
	entropy io.Reader
}

func NewTrustStore(dir string) *TrustStore {
	return &TrustStore{dir: dir, now: time.Now, entropy: rand.Reader}
}

// UserTrustStore uses local application data on Windows so managed credentials
// stay on the PC that created them, even with a roaming user profile.
func UserTrustStore() (*TrustStore, error) {
	base, err := trustConfigDir()
	if err != nil {
		return nil, err
	}
	return NewTrustStore(filepath.Join(base, "kubikles", "companion-trust")), nil
}

// IsPrivatePath reports whether a user-selected export destination would point
// into the managed private-state directory after resolving parent symlinks.
func (s *TrustStore) IsPrivatePath(path string) bool {
	_, err := s.PublicExportPath(path)
	return err != nil
}

// PublicExportPath resolves an export destination to its real parent before
// checking containment, so an alias cannot redirect a public export into the
// private trust store.
func (s *TrustStore) PublicExportPath(path string) (string, error) {
	if s == nil || path == "" {
		return "", errors.New("trust export destination is unavailable")
	}
	destination, err := filepath.Abs(path)
	if err != nil {
		return "", fmt.Errorf("resolve trust export destination: %w", err)
	}
	parent, err := filepath.EvalSymlinks(filepath.Dir(destination))
	if err != nil {
		return "", fmt.Errorf("resolve trust export destination: %w", err)
	}
	parentInfo, err := os.Stat(parent)
	if err != nil || !parentInfo.IsDir() {
		return "", errors.New("trust export destination is unavailable")
	}
	privateDir, err := resolvePath(s.dir)
	if err != nil {
		return "", fmt.Errorf("resolve companion trust storage: %w", err)
	}
	resolvedDestination := filepath.Join(parent, filepath.Base(destination))
	// Windows drive letters can differ for a USB export. Compare directory
	// identities as well as paths so a short-name alias cannot bypass the check.
	if info, err := os.Stat(privateDir); err == nil {
		for dir := parent; ; dir = filepath.Dir(dir) {
			ancestor, err := os.Stat(dir)
			if err != nil {
				return "", fmt.Errorf("inspect trust export directory: %w", err)
			}
			if os.SameFile(info, ancestor) {
				return "", errors.New("trust exports cannot be saved inside Kubikles private trust storage")
			}
			if dir == filepath.Dir(dir) {
				break
			}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	if !strings.EqualFold(filepath.VolumeName(privateDir), filepath.VolumeName(resolvedDestination)) {
		return resolvedDestination, nil
	}
	rel, err := filepath.Rel(privateDir, resolvedDestination)
	if err != nil {
		return "", fmt.Errorf("inspect trust export destination: %w", err)
	}
	if rel == "." || rel == ".." || !strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return "", errors.New("trust exports cannot be saved inside Kubikles private trust storage")
	}
	return resolvedDestination, nil
}

func (s *TrustStore) unavailable() error {
	if s == nil || s.dir == "" || s.now == nil || s.entropy == nil {
		return errors.New("managed companion trust is unavailable. Use your own certificate")
	}
	return nil
}

// Metadata loads existing public metadata. An absent store means setup has not
// been performed yet; it is not an error.
func (s *TrustStore) Metadata() (TrustMetadata, error) {
	if err := s.unavailable(); err != nil {
		return TrustMetadata{}, err
	}
	if _, err := os.Lstat(s.dir); errors.Is(err, os.ErrNotExist) {
		return TrustMetadata{}, nil
	} else if err != nil {
		return TrustMetadata{}, fmt.Errorf("inspect companion trust store: %w", err)
	}
	cert, _, err := s.loadRoot()
	if err != nil {
		return TrustMetadata{}, err
	}
	metadata := metadataForRoot(cert)
	if host, err := s.readLeafHost(); err == nil {
		metadata.LeafHost = host
		if leaf, _, leafErr := s.loadLeaf(); leafErr == nil {
			metadata.LeafExpires = leaf.NotAfter
		}
	}
	return metadata, nil
}

// Prepare creates a root on first explicit setup and issues/reuses the leaf for
// host. It fails closed when an existing root is incomplete, unsafe, or expired.
func (s *TrustStore) Prepare(host string) (TrustMetadata, error) {
	if err := s.unavailable(); err != nil {
		return TrustMetadata{}, err
	}
	normalized, err := NormalizeManagedHost(host)
	if err != nil {
		return TrustMetadata{}, err
	}
	root, key, err := s.loadOrCreateRoot()
	if err != nil {
		return TrustMetadata{}, err
	}
	leaf, err := s.ensureLeaf(root, key, normalized.Host)
	if err != nil {
		return TrustMetadata{}, err
	}
	metadata := metadataForRoot(root)
	metadata.LeafHost = normalized.Host
	metadata.LeafExpires = leaf.Leaf.NotAfter
	return metadata, nil
}

// Never create a new root or switch addresses while starting a saved setup.
func (s *TrustStore) tlsCertificate(host string) (*tls.Certificate, error) {
	if err := s.unavailable(); err != nil {
		return nil, err
	}
	root, key, err := s.loadRoot()
	if err != nil {
		return nil, fmt.Errorf("open saved companion certificate: %w", err)
	}
	saved, err := s.readLeafHost()
	if err != nil || saved != host {
		return nil, errors.New("the saved address changed. Review it in Manage certificate before starting")
	}
	return s.ensureLeaf(root, key, host)
}

// Return the checked pair directly to TLS, without reopening paths or writing
// an unencrypted copy of either Windows key.
func (s *TrustStore) ensureLeaf(root *x509.Certificate, signer crypto.Signer, host string) (*tls.Certificate, error) {
	leaf, key, err := s.loadLeaf()
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("read saved companion certificate: %w", err)
	}
	if err != nil || leaf.VerifyHostname(host) != nil || leaf.CheckSignatureFrom(root) != nil ||
		s.now().Before(leaf.NotBefore) || !leaf.NotAfter.After(s.now().Add(14*24*time.Hour)) {
		leaf, key, err = s.issueLeaf(root, signer, host)
		if err != nil {
			return nil, err
		}
		if err := s.writeLeaf(leaf, key, host); err != nil {
			return nil, err
		}
	} else if saved, err := s.readLeafHost(); err != nil || saved != host {
		if err := s.writeAtomic(leafHostFile, []byte(host)); err != nil {
			return nil, err
		}
	}
	return &tls.Certificate{Certificate: [][]byte{leaf.Raw}, PrivateKey: key, Leaf: leaf}, nil
}

func (s *TrustStore) Export(format string) ([]byte, error) {
	if err := s.unavailable(); err != nil {
		return nil, err
	}
	root, _, err := s.loadRoot()
	if err != nil {
		return nil, err
	}
	switch strings.ToLower(format) {
	case "cer", "der":
		return append([]byte(nil), root.Raw...), nil
	case "mobileconfig":
		return mobileConfig(root), nil
	default:
		return nil, errors.New("trust export format must be cer or mobileconfig")
	}
}

// Apple assigns a UUID to the profile and a separate one to each payload.
// Keep the reverse-DNS identifiers stable, including when an address changes.
// UUID v5 gives each role a repeatable identifier for this public root.
func mobileConfig(root *x509.Certificate) []byte {
	fingerprint := sha256.Sum256(root.Raw)
	certID := fmt.Sprintf("ai.kubikles.companion.%x", fingerprint[:8])
	profileID := fmt.Sprintf("ai.kubikles.companion.profile.%x", fingerprint[:8])
	return []byte(fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>PayloadContent</key>
    <array>
        <dict>
            <key>PayloadCertificateFileName</key><string>Kubikles Companion Root.cer</string>
            <key>PayloadContent</key><data>%s</data>
            <key>PayloadDisplayName</key><string>%s</string>
            <key>PayloadIdentifier</key><string>%s</string>
            <key>PayloadType</key><string>com.apple.security.root</string>
            <key>PayloadUUID</key><string>%s</string>
            <key>PayloadVersion</key><integer>1</integer>
        </dict>
    </array>
    <key>PayloadDisplayName</key><string>Kubikles Companion Trust</string>
    <key>PayloadIdentifier</key><string>%s</string>
    <key>PayloadType</key><string>Configuration</string>
    <key>PayloadUUID</key><string>%s</string>
    <key>PayloadVersion</key><integer>1</integer>
</dict>
</plist>
`, base64.StdEncoding.EncodeToString(root.Raw), xmlEscape(root.Subject.CommonName),
		certID, uuid.NewSHA1(uuid.NameSpaceDNS, []byte(certID)),
		profileID, uuid.NewSHA1(uuid.NameSpaceDNS, []byte(profileID))))
}

func (s *TrustStore) Reset() error {
	if err := s.unavailable(); err != nil {
		return err
	}
	if _, err := os.Lstat(s.dir); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	if err := checkTrustDirectory(s.dir); err != nil {
		return err
	}
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		switch entry.Name() {
		case rootCertificateFile, rootKeyFile, leafCertificateFile, leafKeyFile, leafHostFile:
			if entry.Type().IsRegular() {
				continue
			}
		}
		return errors.New("the certificate folder contains unexpected items. Review the folder before resetting")
	}
	for _, entry := range entries {
		if err := os.Remove(filepath.Join(s.dir, entry.Name())); err != nil {
			return err
		}
	}
	return os.Remove(s.dir)
}

func (s *TrustStore) loadOrCreateRoot() (*x509.Certificate, crypto.Signer, error) {
	if _, err := os.Lstat(s.dir); err == nil {
		return s.loadRoot()
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, nil, err
	}
	serial, err := randomSerial(s.entropy)
	if err != nil {
		return nil, nil, err
	}
	installation := make([]byte, 8)
	if _, err := io.ReadFull(s.entropy, installation); err != nil {
		return nil, nil, fmt.Errorf("generate root identifier: %w", err)
	}
	key, err := rsa.GenerateKey(s.entropy, 2048)
	if err != nil {
		return nil, nil, fmt.Errorf("generate companion root key: %w", err)
	}
	now := s.now()
	template := &x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: "Kubikles Companion " + hex.EncodeToString(installation)}, NotBefore: now.Add(-5 * time.Minute), NotAfter: now.AddDate(5, 0, 0), IsCA: true, BasicConstraintsValid: true, MaxPathLen: 0, MaxPathLenZero: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign | x509.KeyUsageDigitalSignature}
	der, err := x509.CreateCertificate(s.entropy, template, template, &key.PublicKey, key)
	if err != nil {
		return nil, nil, err
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, nil, err
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, nil, err
	}
	if err := os.MkdirAll(filepath.Dir(s.dir), 0700); err != nil {
		return nil, nil, fmt.Errorf("create companion trust parent: %w", err)
	}
	staging := filepath.Join(filepath.Dir(s.dir), "."+filepath.Base(s.dir)+"-"+rand.Text())
	if err := makeTrustDirectory(staging); err != nil {
		return nil, nil, fmt.Errorf("create protected companion trust store: %w", err)
	}
	defer os.RemoveAll(staging)
	if err := checkTrustDirectory(staging); err != nil {
		return nil, nil, err
	}
	if err := writeTrustFile(filepath.Join(staging, rootCertificateFile), rootCertificateFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})); err != nil {
		return nil, nil, err
	}
	if err := writeTrustFile(filepath.Join(staging, rootKeyFile), rootKeyFile, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})); err != nil {
		return nil, nil, err
	}
	if err := os.Rename(staging, s.dir); err != nil {
		if _, statErr := os.Lstat(s.dir); statErr == nil {
			return s.loadRoot()
		}
		return nil, nil, fmt.Errorf("publish companion trust store: %w", err)
	}
	return cert, key, nil
}

func (s *TrustStore) loadRoot() (*x509.Certificate, crypto.Signer, error) {
	if err := checkTrustDirectory(s.dir); err != nil {
		return nil, nil, err
	}
	certBytes, err := s.readPrivate(rootCertificateFile)
	if err != nil {
		return nil, nil, fmt.Errorf("read companion root certificate: %w", err)
	}
	keyBytes, err := s.readPrivate(rootKeyFile)
	if err != nil {
		return nil, nil, fmt.Errorf("read companion root key: %w", err)
	}
	block, _ := pem.Decode(certBytes)
	if block == nil {
		return nil, nil, errors.New("companion root certificate is corrupt; reset companion trust while disabled")
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil || !cert.IsCA || !cert.BasicConstraintsValid || s.now().Before(cert.NotBefore) || s.now().After(cert.NotAfter) {
		return nil, nil, errors.New("companion root certificate is unusable; reset companion trust while disabled")
	}
	defer clear(keyBytes)
	keyBlock, _ := pem.Decode(keyBytes)
	if keyBlock == nil {
		return nil, nil, errors.New("companion root key is corrupt; reset companion trust while disabled")
	}
	defer clear(keyBlock.Bytes)
	key, err := x509.ParsePKCS8PrivateKey(keyBlock.Bytes)
	signer, ok := key.(crypto.Signer)
	if err != nil || !ok {
		return nil, nil, errors.New("companion root key is unusable; reset companion trust while disabled")
	}
	if !publicKeysEqual(cert.PublicKey, signer.Public()) {
		return nil, nil, errors.New("companion root key does not match certificate; reset companion trust while disabled")
	}
	return cert, signer, nil
}

func (s *TrustStore) issueLeaf(root *x509.Certificate, rootKey crypto.Signer, host string) (*x509.Certificate, crypto.Signer, error) {
	serial, err := randomSerial(s.entropy)
	if err != nil {
		return nil, nil, err
	}
	key, err := rsa.GenerateKey(s.entropy, 2048)
	if err != nil {
		return nil, nil, err
	}
	now := s.now()
	expires := now.AddDate(0, 0, 90)
	if expires.After(root.NotAfter) {
		expires = root.NotAfter
	}
	template := &x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: host}, NotBefore: now.Add(-5 * time.Minute), NotAfter: expires, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	if ip := net.ParseIP(host); ip != nil {
		template.IPAddresses = []net.IP{ip}
	} else {
		template.DNSNames = []string{host}
	}
	der, err := x509.CreateCertificate(s.entropy, template, root, &key.PublicKey, rootKey)
	if err != nil {
		return nil, nil, err
	}
	leaf, err := x509.ParseCertificate(der)
	return leaf, key, err
}

func (s *TrustStore) loadLeaf() (*x509.Certificate, crypto.Signer, error) {
	certBytes, err := s.readPrivate(leafCertificateFile)
	if err != nil {
		return nil, nil, err
	}
	keyBytes, err := s.readPrivate(leafKeyFile)
	if err != nil {
		return nil, nil, err
	}
	block, _ := pem.Decode(certBytes)
	if block == nil {
		return nil, nil, errors.New("companion leaf certificate is corrupt")
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return nil, nil, err
	}
	defer clear(keyBytes)
	keyBlock, _ := pem.Decode(keyBytes)
	if keyBlock == nil {
		return nil, nil, errors.New("companion leaf key is corrupt")
	}
	defer clear(keyBlock.Bytes)
	key, err := x509.ParsePKCS8PrivateKey(keyBlock.Bytes)
	signer, ok := key.(crypto.Signer)
	if err != nil || !ok || !publicKeysEqual(cert.PublicKey, signer.Public()) {
		return nil, nil, errors.New("companion leaf key is unusable")
	}
	return cert, signer, nil
}

func (s *TrustStore) writeLeaf(cert *x509.Certificate, key crypto.Signer, host string) error {
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return err
	}
	if err := s.writeAtomic(leafCertificateFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Raw})); err != nil {
		return err
	}
	if err := s.writeAtomic(leafKeyFile, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})); err != nil {
		return err
	}
	return s.writeAtomic(leafHostFile, []byte(host))
}

func (s *TrustStore) readLeafHost() (string, error) {
	b, err := s.readPrivate(leafHostFile)
	return strings.TrimSpace(string(b)), err
}

// The managed store contains only our own short PEM records and one hostname.
// Reject oversized or irregular files before parsing or calling DPAPI.
const maxTrustFileSize = 64 << 10

func (s *TrustStore) readPrivate(name string) ([]byte, error) {
	if err := checkTrustDirectory(s.dir); err != nil {
		return nil, err
	}
	file, err := openTrustFile(filepath.Join(s.dir, name), false)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxTrustFileSize+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxTrustFileSize {
		return nil, errors.New("companion trust file is too large")
	}
	if name == rootKeyFile || name == leafKeyFile {
		return unprotectTrustKey(name, data)
	}
	return data, nil
}

func writeTrustFile(path, name string, data []byte) error {
	if name == rootKeyFile || name == leafKeyFile {
		protected, err := protectTrustKey(name, data)
		if err != nil {
			return err
		}
		data = protected
	}
	file, err := openTrustFile(path, true)
	if err != nil {
		return err
	}
	if _, err = file.Write(data); err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil {
		return err
	}
	return closeErr
}

func resolvePath(path string) (string, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	missing := make([]string, 0)
	for current := abs; ; current = filepath.Dir(current) {
		resolved, err := filepath.EvalSymlinks(current)
		if err == nil {
			for i := len(missing) - 1; i >= 0; i-- {
				resolved = filepath.Join(resolved, missing[i])
			}
			return resolved, nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(current)
		if parent == current {
			return "", err
		}
		missing = append(missing, filepath.Base(current))
	}
}
func (s *TrustStore) writeAtomic(name string, data []byte) error {
	if err := checkTrustDirectory(s.dir); err != nil {
		return err
	}
	tmp := filepath.Join(s.dir, "."+name+"-"+rand.Text())
	defer os.Remove(tmp)
	if err := writeTrustFile(tmp, name, data); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(s.dir, name))
}

func randomSerial(r io.Reader) (*big.Int, error) {
	b := make([]byte, 16)
	if _, err := io.ReadFull(r, b); err != nil {
		return nil, fmt.Errorf("generate certificate serial: %w", err)
	}
	b[0] &= 0x7f
	if allZero(b) {
		b[len(b)-1] = 1
	}
	return new(big.Int).SetBytes(b), nil
}
func allZero(b []byte) bool {
	for _, v := range b {
		if v != 0 {
			return false
		}
	}
	return true
}
func metadataForRoot(cert *x509.Certificate) TrustMetadata { return publicIdentity(cert) }

// publicIdentity describes either a managed root or the server leaf that
// validateTLSConfig has already parsed and matched to the listener.
func publicIdentity(cert *x509.Certificate) TrustMetadata {
	hash := sha256.Sum256(cert.Raw)
	return TrustMetadata{Label: cert.Subject.CommonName, Fingerprint: strings.ToUpper(hex.EncodeToString(hash[:])), ExpiresAt: cert.NotAfter}
}
func publicKeysEqual(a, b any) bool {
	aDER, ea := x509.MarshalPKIXPublicKey(a)
	bDER, eb := x509.MarshalPKIXPublicKey(b)
	return ea == nil && eb == nil && string(aDER) == string(bDER)
}
func xmlEscape(value string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", "\"", "&quot;", "'", "&apos;").Replace(value)
}

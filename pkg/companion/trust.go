package companion

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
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
	"runtime"
	"strings"
	"time"
)

const ManagedTrustUnavailableWindows = "Managed companion trust is unavailable on Windows because Kubikles cannot yet protect the CA private key with verified owner-only storage. Use Advanced certificates."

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
	dir      string
	now      func() time.Time
	entropy  io.Reader
	platform string
}

func NewTrustStore(dir string) *TrustStore {
	return &TrustStore{dir: dir, now: time.Now, entropy: rand.Reader, platform: runtime.GOOS}
}

func DefaultTrustStore(configDir string) *TrustStore {
	return NewTrustStore(filepath.Join(configDir, "kubikles", "companion-trust"))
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
	if s == nil || s.platform == "windows" {
		return errors.New(ManagedTrustUnavailableWindows)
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
	leaf, _, leafErr := s.loadLeaf()
	oldHost, hostErr := s.readLeafHost()
	if leafErr == nil && hostErr == nil && oldHost == normalized.Host && leaf.NotAfter.After(s.now().Add(14*24*time.Hour)) {
		metadata := metadataForRoot(root)
		metadata.LeafHost = oldHost
		metadata.LeafExpires = leaf.NotAfter
		return metadata, nil
	}
	leaf, leafKey, err := s.issueLeaf(root, key, normalized.Host)
	if err != nil {
		return TrustMetadata{}, err
	}
	if err := s.writeLeaf(leaf, leafKey, normalized.Host); err != nil {
		return TrustMetadata{}, err
	}
	metadata := metadataForRoot(root)
	metadata.LeafHost = normalized.Host
	metadata.LeafExpires = leaf.NotAfter
	return metadata, nil
}

func (s *TrustStore) TLSPaths() (string, string, error) {
	if err := s.unavailable(); err != nil {
		return "", "", err
	}
	leaf, _, err := s.loadLeaf()
	if err != nil {
		return "", "", err
	}
	root, _, err := s.loadRoot()
	if err != nil {
		return "", "", err
	}
	if s.now().Before(leaf.NotBefore) || s.now().After(leaf.NotAfter) || leaf.CheckSignatureFrom(root) != nil {
		return "", "", errors.New("companion leaf certificate is unusable; disable and prepare trust again")
	}
	host, err := s.readLeafHost()
	if err != nil || leaf.VerifyHostname(host) != nil {
		return "", "", errors.New("companion leaf certificate does not match its selected host")
	}
	return filepath.Join(s.dir, leafCertificateFile), filepath.Join(s.dir, leafKeyFile), nil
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
		id := sha256.Sum256(root.Raw)
		return []byte(fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>PayloadContent</key><array><dict><key>PayloadCertificateFileName</key><string>Kubikles Companion Root.cer</string><key>PayloadContent</key><data>%s</data><key>PayloadDisplayName</key><string>%s</string><key>PayloadIdentifier</key><string>ai.kubikles.companion.%x</string><key>PayloadType</key><string>com.apple.security.root</string><key>PayloadUUID</key><string>%x</string><key>PayloadVersion</key><integer>1</integer></dict></array><key>PayloadDisplayName</key><string>Kubikles Companion Trust</string><key>PayloadIdentifier</key><string>ai.kubikles.companion.profile.%x</string><key>PayloadType</key><string>Configuration</string><key>PayloadUUID</key><string>%x</string><key>PayloadVersion</key><integer>1</integer></dict></plist>`, base64.StdEncoding.EncodeToString(root.Raw), xmlEscape(root.Subject.CommonName), id[:8], id[8:24], id[:8], id[8:24])), nil
	default:
		return nil, errors.New("trust export format must be cer or mobileconfig")
	}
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
	if err := s.ensureDirectory(); err != nil {
		return err
	}
	return os.RemoveAll(s.dir)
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
	staging, err := os.MkdirTemp(filepath.Dir(s.dir), "."+filepath.Base(s.dir)+"-")
	if err != nil {
		return nil, nil, fmt.Errorf("stage companion trust store: %w", err)
	}
	defer os.RemoveAll(staging)
	if err := os.Chmod(staging, 0700); err != nil {
		return nil, nil, err
	}
	if err := writeNew(staging, rootCertificateFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})); err != nil {
		return nil, nil, err
	}
	if err := writeNew(staging, rootKeyFile, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})); err != nil {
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
	if err := s.ensureDirectory(); err != nil {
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
	keyBlock, _ := pem.Decode(keyBytes)
	if keyBlock == nil {
		return nil, nil, errors.New("companion root key is corrupt; reset companion trust while disabled")
	}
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
	keyBlock, _ := pem.Decode(keyBytes)
	if keyBlock == nil {
		return nil, nil, errors.New("companion leaf key is corrupt")
	}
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
func (s *TrustStore) ensureDirectory() error {
	info, err := os.Lstat(s.dir)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm()&0077 != 0 {
		return errors.New("companion trust store has unsafe permissions; reset companion trust while disabled")
	}
	return nil
}
func (s *TrustStore) readPrivate(name string) ([]byte, error) {
	path := filepath.Join(s.dir, name)
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm()&0077 != 0 {
		return nil, errors.New("unsafe companion trust material")
	}
	return os.ReadFile(path)
}
func writeNew(directory, name string, data []byte) error {
	file, err := os.OpenFile(filepath.Join(directory, name), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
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
	file, err := os.CreateTemp(s.dir, "."+name+"-")
	if err != nil {
		return err
	}
	tmp := file.Name()
	defer os.Remove(tmp)
	if err = file.Chmod(0600); err == nil {
		_, err = file.Write(data)
	}
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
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
func metadataForRoot(cert *x509.Certificate) TrustMetadata {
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

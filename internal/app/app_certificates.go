package app

import (
	"errors"

	"kubikles/pkg/certviewer"
)

var certificatePlugin = bundledPlugin{
	id:          "cert-viewer",
	name:        "Certificate Viewer",
	description: "Inspect PEM chains and expiry dates in Secrets and ConfigMaps.",
}

var errCertificateViewerDisabled = errors.New("Certificate Viewer plugin is disabled")

// CertSubjectInfo contains parsed subject/issuer fields
type CertSubjectInfo struct {
	CommonName         string `json:"commonName"`
	Organization       string `json:"organization"`
	OrganizationalUnit string `json:"organizationalUnit"`
	Country            string `json:"country"`
	Province           string `json:"province"`
	Locality           string `json:"locality"`
}

// CertKeyInfo contains public key information
type CertKeyInfo struct {
	Algorithm string `json:"algorithm"`
	Size      int    `json:"size"`
}

// CertificateInfo contains parsed certificate information for the frontend
type CertificateInfo struct {
	IsCertificate bool `json:"isCertificate"`

	// Subject and Issuer
	Subject    CertSubjectInfo `json:"subject"`
	SubjectRaw string          `json:"subjectRaw"`
	Issuer     CertSubjectInfo `json:"issuer"`
	IssuerRaw  string          `json:"issuerRaw"`

	// Validity
	NotBefore          string `json:"notBefore"`
	NotAfter           string `json:"notAfter"`
	IsExpired          bool   `json:"isExpired"`
	IsNotYetValid      bool   `json:"isNotYetValid"`
	DaysUntilExpiry    int    `json:"daysUntilExpiry"`
	ValidityPercentage int    `json:"validityPercentage"`

	// SANs
	DNSNames       []string `json:"dnsNames"`
	IPAddresses    []string `json:"ipAddresses"`
	EmailAddresses []string `json:"emailAddresses"`

	// Key Info
	PublicKey          CertKeyInfo `json:"publicKey"`
	SignatureAlgorithm string      `json:"signatureAlgorithm"`
	KeyUsage           []string    `json:"keyUsage"`
	ExtKeyUsage        []string    `json:"extKeyUsage"`

	// Identifiers
	SerialNumber string `json:"serialNumber"`
	Version      int    `json:"version"`

	// Fingerprints
	FingerprintSHA256 string `json:"fingerprintSHA256"`
	FingerprintSHA1   string `json:"fingerprintSHA1"`
}

// GetCertificateInfo reports the first certificate, or a non-certificate value.
func (a *App) GetCertificateInfo(pemData string) (*CertificateInfo, error) {
	if !a.plugins.isActive(certificatePlugin.id) {
		return nil, errCertificateViewerDisabled
	}
	if !certviewer.IsPEMCertificate(pemData) {
		return &CertificateInfo{IsCertificate: false}, nil
	}
	info, err := certviewer.ParseCertInfo(pemData)
	if err != nil {
		return nil, err
	}
	return certificateInfo(info), nil
}

// GetAllCertificateInfo parses a complete PEM certificate chain.
func (a *App) GetAllCertificateInfo(pemData string) ([]*CertificateInfo, error) {
	if !a.plugins.isActive(certificatePlugin.id) {
		return nil, errCertificateViewerDisabled
	}
	if !certviewer.IsPEMCertificate(pemData) {
		return nil, errors.New("data does not contain valid PEM certificates")
	}
	infos, err := certviewer.ParseAllCertInfo(pemData)
	if err != nil {
		return nil, err
	}
	result := make([]*CertificateInfo, 0, len(infos))
	for _, info := range infos {
		result = append(result, certificateInfo(info))
	}
	return result, nil
}

// GetIngressCertificateInfo keeps TLS data on the backend. The UI receives
// the same parsed public fields as the certificate inspector.
func (a *App) GetIngressCertificateInfo(namespace, name, uid, secretName string) ([]*CertificateInfo, error) {
	if !a.plugins.isActive(certificatePlugin.id) {
		return nil, errCertificateViewerDisabled
	}
	if a.k8sClient == nil {
		return nil, errors.New("k8s client not initialized")
	}
	chain, err := a.k8sClient.IngressCertificatePEM(namespace, name, uid, secretName)
	if err != nil {
		return nil, err
	}
	return a.GetAllCertificateInfo(chain)
}

func certificateInfo(info *certviewer.CertInfo) *CertificateInfo {
	return &CertificateInfo{
		IsCertificate:      true,
		Subject:            CertSubjectInfo(info.Subject),
		SubjectRaw:         info.SubjectRaw,
		Issuer:             CertSubjectInfo(info.Issuer),
		IssuerRaw:          info.IssuerRaw,
		NotBefore:          info.NotBefore,
		NotAfter:           info.NotAfter,
		IsExpired:          info.IsExpired,
		IsNotYetValid:      info.IsNotYetValid,
		DaysUntilExpiry:    info.DaysUntilExpiry,
		ValidityPercentage: info.ValidityPercentage,
		DNSNames:           info.DNSNames,
		IPAddresses:        info.IPAddresses,
		EmailAddresses:     info.EmailAddresses,
		PublicKey:          CertKeyInfo(info.PublicKey),
		SignatureAlgorithm: info.SignatureAlgorithm,
		KeyUsage:           info.KeyUsage,
		ExtKeyUsage:        info.ExtKeyUsage,
		SerialNumber:       info.SerialNumber,
		Version:            info.Version,
		FingerprintSHA256:  info.FingerprintSHA256,
		FingerprintSHA1:    info.FingerprintSHA1,
	}
}

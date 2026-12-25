package companion

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"
)

func validateTLSConfig(config Config, store *TrustStore, now time.Time) (*url.URL, *tls.Config, error) {
	bindHost, bindPort, err := net.SplitHostPort(config.BindAddress)
	if err != nil || bindPort == "" || bindHost == "" {
		return nil, nil, errors.New("bindAddress must be a host:port")
	}
	port, err := strconv.ParseUint(bindPort, 10, 16)
	if err != nil || port == 0 {
		return nil, nil, errors.New("bindAddress must use a non-zero port")
	}
	origin, err := parseAdvertisedOrigin(config.AdvertisedOrigin)
	if err != nil {
		return nil, nil, err
	}
	effectivePort := origin.Port()
	if effectivePort == "" {
		effectivePort = "443"
	}
	if effectivePort != bindPort {
		return nil, nil, errors.New("advertisedOrigin port must match bindAddress")
	}
	var pair tls.Certificate
	if store != nil {
		managed, err := store.tlsCertificate(origin.Hostname())
		if err != nil {
			return nil, nil, err
		}
		pair = *managed
	} else {
		if config.CertificatePath == "" || config.PrivateKeyPath == "" {
			return nil, nil, errors.New("certificate and private key paths are required")
		}
		pair, err = tls.LoadX509KeyPair(config.CertificatePath, config.PrivateKeyPath)
		if err != nil {
			return nil, nil, errors.New("invalid companion TLS certificate or private key")
		}
	}
	if len(pair.Certificate) == 0 {
		return nil, nil, errors.New("TLS certificate chain is empty")
	}
	certs := make([]*x509.Certificate, 0, len(pair.Certificate))
	for _, der := range pair.Certificate {
		cert, parseErr := x509.ParseCertificate(der)
		if parseErr != nil {
			return nil, nil, errors.New("invalid companion TLS certificate")
		}
		if now.Before(cert.NotBefore) || now.After(cert.NotAfter) {
			return nil, nil, errors.New("companion TLS certificate is not currently valid")
		}
		certs = append(certs, cert)
	}
	for i := 0; i+1 < len(certs); i++ {
		if err := certs[i].CheckSignatureFrom(certs[i+1]); err != nil {
			return nil, nil, errors.New("invalid companion TLS certificate chain")
		}
	}
	leaf := certs[0]
	if len(leaf.ExtKeyUsage) > 0 {
		serverAuth := false
		for _, usage := range leaf.ExtKeyUsage {
			if usage == x509.ExtKeyUsageServerAuth || usage == x509.ExtKeyUsageAny {
				serverAuth = true
			}
		}
		if !serverAuth {
			return nil, nil, errors.New("TLS certificate is not valid for server authentication")
		}
	}
	if err := leaf.VerifyHostname(origin.Hostname()); err != nil {
		return nil, nil, errors.New("TLS certificate does not match advertised host")
	}
	pair.Leaf = leaf
	return origin, &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{pair}}, nil
}

func parseAdvertisedOrigin(raw string) (*url.URL, error) {
	u, err := url.ParseRequestURI(raw)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return nil, errors.New("advertisedOrigin must be an HTTPS origin with no path")
	}
	if u.Port() != "" {
		p, err := strconv.ParseUint(u.Port(), 10, 16)
		if err != nil || p == 0 {
			return nil, errors.New("advertisedOrigin has an invalid port")
		}
	}
	u.Scheme = "https"
	u.Host = strings.ToLower(u.Host)
	u.Path, u.RawPath, u.ForceQuery = "", "", false
	return u, nil
}

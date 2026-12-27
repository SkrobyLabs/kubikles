package app

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"

	"kubikles/pkg/companion"
	"kubikles/pkg/crashlog"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

var companionPlugin = bundledPlugin{
	id:          "companion",
	name:        "Companion",
	description: "Link a phone on a trusted network. The listener stays off until you start it.",
	desktopOnly: true,
	start: func(a *App, assets fs.FS) pluginHooks {
		if !a.initializeCompanion(assets) {
			return pluginHooks{unavailable: "The Companion web assets are unavailable in this build."}
		}
		return pluginHooks{stop: a.shutdownCompanion}
	},
}

type companionState struct {
	// Companion is initialized only by native startup. Server mode deliberately
	// leaves it nil so remote callers cannot administer the phone listener.
	companionMu      sync.Mutex
	companionService *companion.Service
	companionTrust   *companion.TrustStore
	companionClosing bool
}

func (a *App) initializeCompanion(assets fs.FS) bool {
	companionAssets, err := fs.Sub(assets, "frontend/dist")
	if err != nil {
		crashlog.LogError("Companion assets unavailable: %v", err)
		return false
	}
	a.companionMu.Lock()
	store, err := companion.UserTrustStore()
	if err != nil {
		crashlog.LogError("Companion trust path unavailable: %v", err)
	}
	a.companionTrust = store
	a.companionService = companion.NewDesktopService(companionAssets, a.k8sClient, store)
	a.companionService.OnStatusChanged(func() { a.emitEvent("companion:status-changed") })
	a.companionClosing = false
	a.companionMu.Unlock()
	return true
}

func (a *App) shutdownCompanion(ctx context.Context) {
	a.companionMu.Lock()
	a.companionClosing = true
	service := a.companionService
	a.companionMu.Unlock()
	if service == nil {
		return
	}
	shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := service.Shutdown(shutdownCtx); err != nil {
		crashlog.LogError("Companion shutdown failed: %v", err)
	}
}

var saveCompanionTrustFileDialog = runtime.SaveFileDialog
var openCompanionTLSFileDialog = runtime.OpenFileDialog

// CompanionConfig contains only local TLS paths and listener configuration.
// It is retained in memory for the lifetime of the desktop process.
type CompanionConfig struct {
	BindAddress      string `json:"bindAddress"`
	AdvertisedOrigin string `json:"advertisedOrigin"`
	CertificatePath  string `json:"certificatePath"`
	PrivateKeyPath   string `json:"privateKeyPath"`
	CertificateMode  string `json:"certificateMode"`
}

type CompanionSetupInfo struct {
	ManagedAvailable bool                         `json:"managedAvailable"`
	ManagedError     string                       `json:"managedError,omitempty"`
	Addresses        []companion.AddressCandidate `json:"addresses"`
	Trust            companion.TrustMetadata      `json:"trust"`
}

type CompanionStatus struct {
	ServerFingerprint  string `json:"serverFingerprint,omitempty"`
	ServerExpiresAt    string `json:"serverExpiresAt,omitempty"`
	ManagedCertificate bool   `json:"managedCertificate"`
	DesktopContext     string `json:"desktopContext,omitempty"`
	Enabled            bool   `json:"enabled"`
	Connected          bool   `json:"connected"`
	BindAddress        string `json:"bindAddress"`
	AdvertisedOrigin   string `json:"advertisedOrigin"`
}

type CompanionInvitation struct {
	ID        string    `json:"id"`
	URL       string    `json:"url"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type CompanionSession struct {
	ID              string    `json:"id"`
	Label           string    `json:"label"`
	Browser         string    `json:"browser"`
	PairedAt        time.Time `json:"pairedAt"`
	LastSeen        time.Time `json:"lastSeen"`
	CookieExpiresAt time.Time `json:"cookieExpiresAt"`
}

func (a *App) companionForNative() (*companion.Service, error) {
	a.companionMu.Lock()
	defer a.companionMu.Unlock()
	if a.companionClosing {
		return nil, errors.New("companion service is shutting down")
	}
	if a.companionService == nil {
		return nil, errors.New("companion service is available only in the desktop application")
	}
	return a.companionService, nil
}

func (a *App) GetCompanionStatus() (CompanionStatus, error) {
	service, err := a.companionForNative()
	if err != nil {
		return CompanionStatus{}, err
	}
	status := service.Status()
	return CompanionStatus(status), nil
}

func (a *App) EnableCompanion(config CompanionConfig) error {
	// Keep the lifecycle lock through Enable. shutdown marks closing under the
	// same lock, so it either waits for this epoch and disables it or prevents
	// a later epoch from starting.
	a.companionMu.Lock()
	defer a.companionMu.Unlock()
	if a.companionClosing {
		return errors.New("companion service is shutting down")
	}
	service := a.companionService
	if service == nil {
		return errors.New("companion service is available only in the desktop application")
	}
	if config.CertificateMode == "managed" {
		if service.Status().Enabled {
			return errors.New("disable companion before changing its address or trust")
		}
		if a.companionTrust == nil {
			return errors.New("companion trust store is unavailable")
		}
		return service.EnableManaged(context.Background(), a.companionTrust, config.AdvertisedOrigin)
	}
	if config.BindAddress == "" {
		config.BindAddress = "0.0.0.0:8443"
	}
	return service.Enable(context.Background(), companion.Config{
		BindAddress: config.BindAddress, AdvertisedOrigin: config.AdvertisedOrigin,
		CertificatePath: config.CertificatePath, PrivateKeyPath: config.PrivateKeyPath,
	})
}

// GetCompanionSetupInfo is a native-only projection for the onboarding wizard.
// It never creates a root or reveals private trust-store paths.
func (a *App) GetCompanionSetupInfo() (CompanionSetupInfo, error) {
	a.companionMu.Lock()
	defer a.companionMu.Unlock()
	if a.companionClosing {
		return CompanionSetupInfo{}, errors.New("companion service is shutting down")
	}
	if a.companionService == nil {
		return CompanionSetupInfo{}, errors.New("companion service is available only in the desktop application")
	}
	addresses, err := companion.DiscoverAddresses()
	if err != nil {
		return CompanionSetupInfo{}, err
	}
	info := CompanionSetupInfo{ManagedAvailable: true, Addresses: addresses}
	if a.companionTrust == nil {
		info.ManagedAvailable = false
		info.ManagedError = "companion trust store is unavailable"
		return info, nil
	}
	metadata, err := a.companionTrust.Metadata()
	if err != nil {
		// A locked or unreadable store must not prevent recovery or use of
		// an independently supplied certificate and key.
		info.ManagedAvailable = false
		info.ManagedError = err.Error()
		return info, nil
	}
	info.Trust = metadata
	return info, nil
}

func (a *App) PrepareCompanionTrust(host string) (companion.TrustMetadata, error) {
	a.companionMu.Lock()
	defer a.companionMu.Unlock()
	if a.companionClosing {
		return companion.TrustMetadata{}, errors.New("companion service is shutting down")
	}
	if a.companionService == nil || a.companionTrust == nil {
		return companion.TrustMetadata{}, errors.New("companion service is available only in the desktop application")
	}
	if a.companionService.Status().Enabled {
		return companion.TrustMetadata{}, errors.New("disable companion before changing its address or trust")
	}
	return a.companionTrust.Prepare(host)
}

// SelectCompanionTLSFile returns only the path picked by the desktop user.
// Loading and validating the key pair remains part of EnableCompanion.
func (a *App) SelectCompanionTLSFile(field string) (string, error) {
	service, err := a.companionForNative()
	if err != nil {
		return "", err
	}
	if service.Status().Enabled {
		return "", errors.New("stop companion before changing the certificate")
	}
	var filter runtime.FileFilter
	switch field {
	case "certificatePath":
		filter = runtime.FileFilter{DisplayName: "TLS certificate", Pattern: "*.pem;*.crt;*.cer"}
	case "privateKeyPath":
		filter = runtime.FileFilter{DisplayName: "TLS private key", Pattern: "*.pem;*.key"}
	default:
		return "", errors.New("choose a certificate or private key")
	}
	return openCompanionTLSFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title:   "Choose " + filter.DisplayName,
		Filters: []runtime.FileFilter{filter, {DisplayName: "All files", Pattern: "*.*"}},
	})
}

// ExportCompanionTrust presents a native save dialog for the public-only CA
// artifact. Cancellation is intentionally a no-op.
func (a *App) ExportCompanionTrust(format string) error {
	a.companionMu.Lock()
	if a.companionClosing {
		a.companionMu.Unlock()
		return errors.New("companion service is shutting down")
	}
	store := a.companionTrust
	a.companionMu.Unlock()
	if store == nil {
		return errors.New("companion service is available only in the desktop application")
	}
	contents, err := store.Export(format)
	if err != nil {
		return err
	}
	filename, filter := "kubikles-companion-root.cer", "*.cer"
	if format == "mobileconfig" {
		filename, filter = "kubikles-companion-root.mobileconfig", "*.mobileconfig"
	}
	destination, err := saveCompanionTrustFileDialog(a.ctx, runtime.SaveDialogOptions{DefaultFilename: filename, Title: "Save Kubikles Companion Trust", Filters: []runtime.FileFilter{{DisplayName: "Trust file", Pattern: filter}}})
	if err != nil || destination == "" {
		return err
	}
	destination, err = store.PublicExportPath(destination)
	if err != nil {
		return err
	}
	return writePublicTrustExport(destination, contents)
}

func writePublicTrustExport(destination string, contents []byte) error {
	directory := filepath.Dir(destination)
	temp, err := os.CreateTemp(directory, ".kubikles-trust-")
	if err != nil {
		return fmt.Errorf("stage trust export: %w", err)
	}
	tempName := temp.Name()
	defer os.Remove(tempName)
	if _, err = temp.Write(contents); err == nil {
		err = temp.Sync()
	}
	if closeErr := temp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return fmt.Errorf("write trust export: %w", err)
	}
	if err := os.Chmod(tempName, 0644); err != nil {
		return err
	}
	return os.Rename(tempName, destination)
}

func (a *App) ResetCompanionTrust() error {
	a.companionMu.Lock()
	defer a.companionMu.Unlock()
	if a.companionClosing {
		return errors.New("companion service is shutting down")
	}
	if a.companionService == nil || a.companionTrust == nil {
		return errors.New("companion service is available only in the desktop application")
	}
	if a.companionService.Status().Enabled {
		return errors.New("disable companion before resetting its trust root")
	}
	return a.companionTrust.Reset()
}

func (a *App) DisableCompanion() error {
	service, err := a.companionForNative()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return service.Disable(ctx)
}

func (a *App) CreateCompanionInvitation() (CompanionInvitation, error) {
	service, err := a.companionForNative()
	if err != nil {
		return CompanionInvitation{}, err
	}
	invitation, err := service.CreateInvitation()
	if err != nil {
		return CompanionInvitation{}, err
	}
	return CompanionInvitation{ID: invitation.ID, URL: invitation.URL, ExpiresAt: invitation.ExpiresAt}, nil
}

func (a *App) CancelCompanionInvitation(id string) error {
	service, err := a.companionForNative()
	if err != nil {
		return err
	}
	service.CancelInvitation(id)
	return nil
}

func (a *App) ListCompanionSessions() ([]CompanionSession, error) {
	service, err := a.companionForNative()
	if err != nil {
		return nil, err
	}
	sessions, err := service.ListPairings()
	if err != nil {
		return nil, err
	}
	result := make([]CompanionSession, len(sessions))
	for i, session := range sessions {
		result[i] = CompanionSession{ID: session.ID, Label: session.Label, Browser: session.Browser, PairedAt: session.PairedAt, LastSeen: session.LastSeen, CookieExpiresAt: session.CookieExpiresAt}
	}
	return result, nil
}

func (a *App) RevokeCompanionSession(id string) error {
	service, err := a.companionForNative()
	if err != nil {
		return err
	}
	return service.RevokeSession(id)
}

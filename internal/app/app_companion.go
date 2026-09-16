package app

import (
	"context"
	"errors"
	"time"

	"kubikles/pkg/companion"
)

// CompanionConfig contains only local TLS paths and listener configuration.
// It is retained in memory for the lifetime of the desktop process.
type CompanionConfig struct {
	BindAddress      string `json:"bindAddress"`
	AdvertisedOrigin string `json:"advertisedOrigin"`
	CertificatePath  string `json:"certificatePath"`
	PrivateKeyPath   string `json:"privateKeyPath"`
}

type CompanionStatus struct {
	Enabled          bool   `json:"enabled"`
	BindAddress      string `json:"bindAddress"`
	AdvertisedOrigin string `json:"advertisedOrigin"`
}

type CompanionInvitation struct {
	URL       string    `json:"url"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type CompanionSession struct {
	ID       string    `json:"id"`
	Label    string    `json:"label"`
	Browser  string    `json:"browser"`
	PairedAt time.Time `json:"pairedAt"`
	LastSeen time.Time `json:"lastSeen"`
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
	return CompanionStatus{Enabled: status.Enabled, BindAddress: status.BindAddress, AdvertisedOrigin: status.AdvertisedOrigin}, nil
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
	if config.BindAddress == "" {
		config.BindAddress = "0.0.0.0:8443"
	}
	return service.Enable(context.Background(), companion.Config{
		BindAddress: config.BindAddress, AdvertisedOrigin: config.AdvertisedOrigin,
		CertificatePath: config.CertificatePath, PrivateKeyPath: config.PrivateKeyPath,
	})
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
	return CompanionInvitation{URL: invitation.URL, ExpiresAt: invitation.ExpiresAt}, nil
}

func (a *App) ListCompanionSessions() ([]CompanionSession, error) {
	service, err := a.companionForNative()
	if err != nil {
		return nil, err
	}
	sessions := service.ListSessions()
	result := make([]CompanionSession, len(sessions))
	for i, session := range sessions {
		result[i] = CompanionSession{ID: session.ID, Label: session.Label, Browser: session.Browser, PairedAt: session.PairedAt, LastSeen: session.LastSeen}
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

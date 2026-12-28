package companion

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"sync"
	"time"

	"kubikles/pkg/k8s"
)

const (
	cookieName    = "__Host-kubikles-companion"
	invitationTTL = 5 * time.Minute
	// Browsers limit persistent cookies. Renew during normal use without
	// setting an expiry on the desktop's revocable pairing.
	sessionCookieLifetime = 400 * 24 * time.Hour
	maxSessions           = 16
	maxStreams            = 4
	maxRequestBody        = 16 << 10
	shutdownDeadline      = 5 * time.Second
)

// Config is the desktop-only configuration for the direct TLS companion listener.
// Certificate material is always read from the configured local file paths.
type Config struct {
	BindAddress      string `json:"bindAddress"`
	AdvertisedOrigin string `json:"advertisedOrigin"`
	CertificatePath  string `json:"certificatePath"`
	PrivateKeyPath   string `json:"privateKeyPath"`
}

// Status is a non-secret projection of the companion service state.
type Status struct {
	ServerFingerprint  string `json:"serverFingerprint,omitempty"`
	ServerExpiresAt    string `json:"serverExpiresAt,omitempty"`
	ManagedCertificate bool   `json:"managedCertificate"`
	DesktopContext     string `json:"desktopContext,omitempty"`
	Enabled            bool   `json:"enabled"`
	Connected          bool   `json:"connected"`
	BindAddress        string `json:"bindAddress"`
	AdvertisedOrigin   string `json:"advertisedOrigin"`
}

// Invitation is returned once to the native desktop UI. Its URL contains the
// short-lived pairing secret only in a fragment, which browsers do not send.
type Invitation struct {
	ID        string    `json:"id"`
	URL       string    `json:"url"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// SessionSummary is the non-secret management projection used by desktop UI.
type SessionSummary struct {
	ID              string    `json:"id"`
	Label           string    `json:"label"`
	Browser         string    `json:"browser"`
	PairedAt        time.Time `json:"pairedAt"`
	LastSeen        time.Time `json:"lastSeen"`
	CookieExpiresAt time.Time `json:"cookieExpiresAt"`
}

// Service owns a separately enabled companion HTTPS listener. NewService is
// deliberately inert; only Enable can bind a socket.
type Service struct {
	mu            sync.Mutex
	assets        fs.FS
	kubeClient    *k8s.Client
	now           func() time.Time
	entropy       io.Reader
	active        *serviceEpoch
	pairings      *pairingStore
	statusChanged func()
}

type serviceEpoch struct {
	service  *Service
	config   Config
	origin   *url.URL
	listener net.Listener
	server   *http.Server
	registry *sessionRegistry
	actions  *evictionStore
	onCall   *actionStore
	cancel   context.CancelFunc
	done     chan struct{}

	serverIdentity     TrustMetadata
	managedCertificate bool
	eventStreams       int // authenticated browser event streams, guarded by service.mu

	connectionsMu sync.Mutex
	connections   map[net.Conn]struct{}
}

// NewService creates a disabled companion service. assets must be rooted at a
// distribution containing companion/index.html and assets/. It does not bind,
// start goroutines, or expose an HTTP administration endpoint.
func NewService(assets fs.FS, kubeClient *k8s.Client) *Service {
	return &Service{assets: assets, kubeClient: kubeClient, now: time.Now, entropy: rand.Reader}
}

// OnStatusChanged registers a desktop notification for listener and connection changes.
// The notification carries no addresses, secrets or session information.
// Callers can re-read Status without racing delivery of older events.
func (s *Service) OnStatusChanged(notify func()) {
	s.mu.Lock()
	s.statusChanged = notify
	s.mu.Unlock()
}

// Enable validates all TLS and origin inputs before publishing a new active
// epoch. A service already enabled must be explicitly disabled first.
func (s *Service) Enable(ctx context.Context, config Config) error {
	return s.enable(ctx, config, nil)
}

// EnableManaged reuses a previously prepared root and renews only its server
// certificate when necessary. No private key material crosses the UI boundary.
func (s *Service) EnableManaged(ctx context.Context, store *TrustStore, selectedHost string) error {
	host, err := NormalizeManagedHost(selectedHost)
	if err != nil {
		return err
	}
	if err := store.unavailable(); err != nil {
		return err
	}
	return s.enable(ctx, Config{BindAddress: host.BindAddress, AdvertisedOrigin: host.AdvertisedURL}, store)
}

func (s *Service) enable(ctx context.Context, config Config, store *TrustStore) error {
	s.mu.Lock()
	var notify func()
	defer func() {
		s.mu.Unlock()
		if notify != nil {
			notify()
		}
	}()
	if s.active != nil {
		return errors.New("companion service is already enabled")
	}
	origin, tlsConfig, err := validateTLSConfig(config, store, s.now())
	if err != nil {
		return err
	}
	listener, err := net.Listen("tcp", config.BindAddress)
	if err != nil {
		return explainListenerError(config.BindAddress, err)
	}
	epochCtx, cancel := context.WithCancel(context.Background())
	e := &serviceEpoch{
		service: s, config: config, origin: origin, listener: listener,
		serverIdentity: publicIdentity(tlsConfig.Certificates[0].Leaf), managedCertificate: store != nil,
		registry: newSessionRegistry(s.now, s.entropy, s.kubeClient, epochCtx), cancel: cancel,
		done: make(chan struct{}), connections: make(map[net.Conn]struct{}),
	}
	if s.pairings != nil {
		binding, err := pairingBinding(origin, tlsConfig, store)
		if err == nil {
			err = e.registry.restorePairings(s.pairings, binding)
		}
		if err != nil {
			cancel()
			_ = listener.Close()
			return err
		}
	}
	e.actions = newEvictionStore(s.now, s.entropy)
	e.registry.actions = e.actions
	e.onCall = newActionStore(s.now, s.entropy)
	e.registry.onCall = e.onCall
	mux := http.NewServeMux()
	e.registerRoutes(mux)
	e.server = &http.Server{
		Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second,
		IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10,
		ConnState: e.connectionState,
	}
	s.active = e
	notify = s.statusChanged
	go e.serve(tlsConfig)
	go func() {
		select {
		case <-ctx.Done():
			_ = s.disableEpoch(e, context.Background())
		case <-e.done:
		}
	}()
	return nil
}

// Disable is the desktop's explicit "Stop and sign out" action.
func (s *Service) Disable(ctx context.Context) error {
	s.mu.Lock()
	e := s.active
	var err error
	if e != nil && s.pairings != nil {
		err = e.registry.forgetPairings()
	}
	s.mu.Unlock()
	return errors.Join(err, s.disableEpoch(e, ctx))
}

// Shutdown ends this listener's requests, invitations and streams. Saved
// pairings can resume when the same listener is explicitly started again.
func (s *Service) Shutdown(ctx context.Context) error {
	s.mu.Lock()
	e := s.active
	s.mu.Unlock()
	return s.disableEpoch(e, ctx)
}

// disableEpoch only stops e when it is still the active listener. A cancelled
// Enable caller from an old epoch must never tear down a newer listener.
func (s *Service) disableEpoch(e *serviceEpoch, ctx context.Context) error {
	if e == nil {
		return nil
	}
	if !s.detach(e) {
		return nil
	}
	return e.stop(ctx)
}

// Both normal shutdown and a failed listener clear the same indicator. An
// older listener completing after a restart cannot clear the new status.
func (s *Service) detach(e *serviceEpoch) bool {
	s.mu.Lock()
	if s.active != e {
		s.mu.Unlock()
		return false
	}
	s.active = nil
	notify := s.statusChanged
	s.mu.Unlock()
	if notify != nil {
		notify()
	}
	return true
}

// Status returns only safe desktop administration state.
func (s *Service) Status() Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.active == nil {
		return Status{}
	}
	status := Status{Enabled: true, Connected: s.active.eventStreams > 0, BindAddress: s.active.config.BindAddress,
		AdvertisedOrigin: s.active.origin.String(), ServerFingerprint: s.active.serverIdentity.Fingerprint,
		ManagedCertificate: s.active.managedCertificate}
	if !s.active.serverIdentity.ExpiresAt.IsZero() {
		status.ServerExpiresAt = s.active.serverIdentity.ExpiresAt.UTC().Format(time.RFC3339)
	}
	if s.kubeClient != nil {
		status.DesktopContext = s.kubeClient.GetCurrentContext()
	}
	return status
}

// CreateInvitation replaces any prior invitation and returns the new pairing URL.
func (s *Service) CreateInvitation() (Invitation, error) {
	s.mu.Lock()
	e := s.active
	s.mu.Unlock()
	if e == nil {
		return Invitation{}, errors.New("companion service is disabled")
	}
	return e.registry.createInvitation(e.origin)
}

// CancelInvitation invalidates only the matching unused code. A delayed
// cancellation cannot revoke a new invitation or a successfully paired phone.
func (s *Service) CancelInvitation(id string) {
	s.mu.Lock()
	e := s.active
	s.mu.Unlock()
	if e == nil || id == "" {
		return
	}
	r := e.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.invitation != nil && r.invitation.id == id {
		r.invitation = nil
	}
}

// ListSessions returns revocable sessions, including currently disconnected browsers.
func (s *Service) ListSessions() []SessionSummary {
	sessions, _ := s.ListPairings()
	return sessions
}

// ListPairings lets the desktop show and revoke saved phones before it opens
// the network listener. Storage errors must not look like an empty list.
func (s *Service) ListPairings() ([]SessionSummary, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.active != nil {
		return s.active.registry.listSessions(), nil
	}
	if s.pairings == nil {
		return nil, nil
	}
	records, err := s.pairings.load()
	if err != nil {
		return nil, err
	}
	sessions := make([]SessionSummary, 0, len(records))
	for _, record := range records {
		sessions = append(sessions, record.SessionSummary)
	}
	return sessions, nil
}

// RevokeSession invalidates one browser session. Revoking an absent ID is safe.
func (s *Service) RevokeSession(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.active != nil {
		return s.active.registry.revoke(id)
	}
	if s.pairings != nil {
		return s.pairings.remove(id)
	}
	return nil
}

func (e *serviceEpoch) serve(tlsConfig *tls.Config) {
	err := e.server.Serve(tls.NewListener(e.listener, tlsConfig))
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		e.registry.invalidateAll()
		e.cancel()
		e.service.detach(e)
	}
	close(e.done)
}

func (e *serviceEpoch) stop(caller context.Context) error {
	e.registry.invalidateAll()
	e.cancel()
	e.connectionsMu.Lock()
	for conn := range e.connections {
		_ = conn.Close()
	}
	e.connectionsMu.Unlock()
	// Close also interrupts connections that are still in the TLS handshake and
	// therefore have not reached ConnState. Session admission is already closed,
	// so force-closing here preserves the bounded Disable contract.
	_ = e.server.Close()
	deadline := time.Now().Add(shutdownDeadline)
	if d, ok := caller.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	shutdownCtx, cancel := context.WithDeadline(context.Background(), deadline)
	defer cancel()
	select {
	case <-e.done:
	case <-shutdownCtx.Done():
		return shutdownCtx.Err()
	}
	return nil
}

func (e *serviceEpoch) connectionState(conn net.Conn, state http.ConnState) {
	e.connectionsMu.Lock()
	defer e.connectionsMu.Unlock()
	if state == http.StateNew || state == http.StateActive || state == http.StateIdle {
		e.connections[conn] = struct{}{}
	} else {
		delete(e.connections, conn)
	}
}

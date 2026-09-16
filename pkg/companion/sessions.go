package companion

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"io"
	"net"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	"kubikles/pkg/k8s"
)

type sessionRegistry struct {
	mu         sync.Mutex
	now        func() time.Time
	entropy    io.Reader
	kubeClient *k8s.Client
	epochCtx   context.Context

	invitation *storedInvitation
	sessions   map[string]*companionSession
	byToken    map[[32]byte]*companionSession
	limits     map[string]pairLimit
}

type storedInvitation struct {
	hash      [32]byte
	expiresAt time.Time
}
type pairLimit struct {
	started time.Time
	count   int
}

type companionSession struct {
	id                             string
	tokenHash                      [32]byte
	csrfHash                       [32]byte
	csrfToken                      string
	label, browser, initialContext string
	pairedAt, lastSeen             time.Time
	ctx                            context.Context
	cancel                         context.CancelFunc
	streams                        int
	revoked                        bool
}

type requestScope struct {
	session *companionSession
	ctx     context.Context
	stop    func()
}
type sessionContextKey struct{}

func newSessionRegistry(now func() time.Time, entropy io.Reader, kubeClient *k8s.Client, epochCtx context.Context) *sessionRegistry {
	return &sessionRegistry{now: now, entropy: entropy, kubeClient: kubeClient, epochCtx: epochCtx, sessions: make(map[string]*companionSession), byToken: make(map[[32]byte]*companionSession), limits: make(map[string]pairLimit)}
}

func (r *sessionRegistry) randomToken() (string, [32]byte, error) {
	var bytes [32]byte
	if _, err := io.ReadFull(r.entropy, bytes[:]); err != nil {
		return "", [32]byte{}, err
	}
	raw := base64.RawURLEncoding.EncodeToString(bytes[:])
	return raw, sha256.Sum256([]byte(raw)), nil
}

func (r *sessionRegistry) createInvitation(origin *url.URL) (Invitation, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	token, hash, err := r.randomToken()
	if err != nil {
		return Invitation{}, errors.New("unable to create companion invitation")
	}
	expires := r.now().Add(invitationTTL)
	r.invitation = &storedInvitation{hash: hash, expiresAt: expires}
	return Invitation{URL: origin.String() + "/companion/#pair=" + token, ExpiresAt: expires}, nil
}

func (r *sessionRegistry) exchange(token, label, browser string) (*companionSession, string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.now()
	hash := sha256.Sum256([]byte(token))
	if r.invitation == nil || !now.Before(r.invitation.expiresAt) || subtle.ConstantTimeCompare(hash[:], r.invitation.hash[:]) != 1 {
		if r.invitation != nil && !now.Before(r.invitation.expiresAt) {
			r.invitation = nil
		}
		return nil, "", errInvitationUnavailable
	}
	if len(r.sessions) >= maxSessions {
		return nil, "", errCapacity
	}
	credential, credentialHash, err := r.randomToken()
	if err != nil {
		return nil, "", errEntropy
	}
	csrf, csrfHash, err := r.randomToken()
	if err != nil {
		return nil, "", errEntropy
	}
	id, _, err := r.randomToken()
	if err != nil {
		return nil, "", errEntropy
	}
	initialContext := ""
	if r.kubeClient != nil {
		initialContext = r.kubeClient.GetCurrentContext()
	}
	ctx, cancel := context.WithCancel(r.epochCtx)
	s := &companionSession{id: id, tokenHash: credentialHash, csrfHash: csrfHash, csrfToken: csrf, label: sanitizeDisplay(label), browser: sanitizeDisplay(browser), initialContext: initialContext, pairedAt: now, lastSeen: now, ctx: ctx, cancel: cancel}
	if s.label == "" {
		s.label = "Companion browser"
	}
	r.sessions[s.id], r.byToken[s.tokenHash] = s, s
	r.invitation = nil
	return s, credential, nil
}

var (
	errInvitationUnavailable = errors.New("invitation unavailable")
	errCapacity              = errors.New("capacity reached")
	errEntropy               = errors.New("entropy unavailable")
)

func (r *sessionRegistry) authenticate(token string) *companionSession {
	hash := sha256.Sum256([]byte(token))
	r.mu.Lock()
	defer r.mu.Unlock()
	s := r.byToken[hash]
	if s == nil || s.revoked {
		return nil
	}
	select {
	case <-s.ctx.Done():
		return nil
	default:
	}
	s.lastSeen = r.now()
	return s
}

func (r *sessionRegistry) touch(s *companionSession) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !s.revoked {
		s.lastSeen = r.now()
	}
}

func (r *sessionRegistry) validateCSRF(s *companionSession, csrf string) bool {
	got := sha256.Sum256([]byte(csrf))
	r.mu.Lock()
	defer r.mu.Unlock()
	return !s.revoked && subtle.ConstantTimeCompare(got[:], s.csrfHash[:]) == 1
}

func (r *sessionRegistry) sessionInfo(s *companionSession) SessionInfo {
	r.mu.Lock()
	defer r.mu.Unlock()
	return SessionInfo{ID: s.id, Label: s.label, Browser: s.browser, PairedAt: s.pairedAt, LastSeen: s.lastSeen, InitialContext: s.initialContext, CSRFToken: s.csrfToken}
}

func (r *sessionRegistry) listSessions() []SessionSummary {
	r.mu.Lock()
	defer r.mu.Unlock()
	result := make([]SessionSummary, 0, len(r.sessions))
	for _, s := range r.sessions {
		if !s.revoked {
			result = append(result, SessionSummary{ID: s.id, Label: s.label, Browser: s.browser, PairedAt: s.pairedAt, LastSeen: s.lastSeen})
		}
	}
	sort.Slice(result, func(i, j int) bool { return result[i].PairedAt.Before(result[j].PairedAt) })
	return result
}

func (r *sessionRegistry) revoke(id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if s := r.sessions[id]; s != nil {
		r.invalidateLocked(s)
	}
}
func (r *sessionRegistry) invalidateAll() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.invitation = nil
	for _, s := range r.sessions {
		r.invalidateLocked(s)
	}
}
func (r *sessionRegistry) invalidateLocked(s *companionSession) {
	if s.revoked {
		return
	}
	s.revoked = true
	delete(r.sessions, s.id)
	delete(r.byToken, s.tokenHash)
	s.cancel()
}

func (r *sessionRegistry) admitPair(remote string) error {
	host, _, err := net.SplitHostPort(remote)
	if err != nil {
		host = remote
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.now()
	for ip, state := range r.limits {
		if now.Sub(state.started) >= time.Minute {
			delete(r.limits, ip)
		}
	}
	state, found := r.limits[host]
	if !found && len(r.limits) >= 1024 {
		return errCapacity
	}
	if !found {
		state.started = now
	}
	if state.count >= 10 {
		return errRateLimit
	}
	state.count++
	r.limits[host] = state
	return nil
}

var errRateLimit = errors.New("rate limited")

// sessionFromContext returns the authenticated request scope installed by
// authenticated. Later companion route owners must use this rather than access
// the registry directly.
func sessionFromContext(ctx context.Context) *requestScope {
	scope, _ := ctx.Value(sessionContextKey{}).(*requestScope)
	return scope
}
func (s *requestScope) Context() context.Context {
	if s == nil {
		return context.Background()
	}
	return s.ctx
}
func (s *requestScope) ID() string {
	if s == nil || s.session == nil {
		return ""
	}
	return s.session.id
}
func (s *requestScope) InitialContext() string {
	if s == nil || s.session == nil {
		return ""
	}
	return s.session.initialContext
}
func (s *requestScope) alive() bool {
	if s == nil {
		return false
	}
	select {
	case <-s.ctx.Done():
		return false
	default:
		return true
	}
}

// acquireStream reserves one of the session's bounded stream slots. Calling the
// returned release function more than once is safe.
func acquireStream(ctx context.Context) (func(), error) {
	scope := sessionFromContext(ctx)
	if scope == nil || !scope.alive() {
		return nil, errors.New("session unavailable")
	}
	r := scope.session
	// The session registry mutex is intentionally reached through the service
	// attached to the request context by authenticated; sessions never own I/O.
	registry := registryFromContext(ctx)
	if registry == nil {
		return nil, errors.New("session unavailable")
	}
	registry.mu.Lock()
	if r.revoked || r.streams >= maxStreams {
		registry.mu.Unlock()
		return nil, errCapacity
	}
	r.streams++
	registry.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			registry.mu.Lock()
			if r.streams > 0 {
				r.streams--
			}
			registry.mu.Unlock()
		})
	}, nil
}

type registryContextKey struct{}

func registryFromContext(ctx context.Context) *sessionRegistry {
	r, _ := ctx.Value(registryContextKey{}).(*sessionRegistry)
	return r
}

func sanitizeDisplay(value string) string {
	var b strings.Builder
	n := 0
	for _, r := range value {
		if n >= 128 {
			break
		}
		if unicode.IsControl(r) {
			continue
		}
		b.WriteRune(r)
		n++
	}
	return strings.TrimSpace(b.String())
}

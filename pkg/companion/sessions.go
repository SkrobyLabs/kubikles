package companion

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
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
	pairings   *pairingStore
	binding    [32]byte
	closed     bool
	actions    *evictionStore
	onCall     *actionStore
}

type storedInvitation struct {
	id        string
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
	cookieExpiresAt                time.Time
	ctx                            context.Context
	cancel                         context.CancelFunc
	streams                        int
	revoked                        bool
	outputStopped                  atomic.Bool
	outputsMu                      sync.Mutex
	outputs                        map[*outputFence]struct{}
}

// outputFence is registered before a session-owned response or stream writes.
// It lets revocation force any blocked writer to observe an immediate deadline.
type outputFence struct {
	controller *http.ResponseController
	stopped    atomic.Bool
}

type requestScope struct {
	session  *companionSession
	ctx      context.Context
	stop     func()
	registry *sessionRegistry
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
	if r.closed {
		return Invitation{}, errInvitationUnavailable
	}
	token, hash, err := r.randomToken()
	if err != nil {
		return Invitation{}, errors.New("unable to create companion invitation")
	}
	expires := r.now().Add(invitationTTL)
	// The UI cancels by a separate identifier, never by echoing the bearer URL.
	r.invitation = &storedInvitation{id: rand.Text(), hash: hash, expiresAt: expires}
	return Invitation{ID: r.invitation.id, URL: origin.String() + "/companion/#pair=" + token, ExpiresAt: expires}, nil
}

func (r *sessionRegistry) exchange(token, label, browser string) (*companionSession, string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.now()
	hash := sha256.Sum256([]byte(token))
	if r.closed || r.invitation == nil || !now.Before(r.invitation.expiresAt) || subtle.ConstantTimeCompare(hash[:], r.invitation.hash[:]) != 1 {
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
	s := &companionSession{id: id, tokenHash: credentialHash, csrfHash: csrfHash, csrfToken: csrf, label: sanitizeDisplay(label), browser: sanitizeDisplay(browser), initialContext: initialContext, pairedAt: now, lastSeen: now, ctx: ctx, cancel: cancel, outputs: make(map[*outputFence]struct{})}
	if s.label == "" {
		s.label = "Companion browser"
	}
	s.cookieExpiresAt = now.Add(sessionCookieLifetime)
	if err := r.savePairingLocked(s, true); err != nil {
		cancel()
		return nil, "", err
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
	return SessionInfo{ID: s.id, Label: s.label, Browser: s.browser, PairedAt: s.pairedAt, LastSeen: s.lastSeen, CookieExpiresAt: s.cookieExpiresAt, InitialContext: s.initialContext, CSRFToken: s.csrfToken}
}

func (r *sessionRegistry) listSessions() []SessionSummary {
	r.mu.Lock()
	defer r.mu.Unlock()
	result := make([]SessionSummary, 0, len(r.sessions))
	for _, s := range r.sessions {
		if !s.revoked {
			result = append(result, s.summary())
		}
	}
	sort.Slice(result, func(i, j int) bool { return result[i].PairedAt.Before(result[j].PairedAt) })
	return result
}

func (r *sessionRegistry) revoke(id string) error {
	r.mu.Lock()
	if r.pairings != nil {
		if err := r.pairings.remove(id); err != nil {
			r.mu.Unlock()
			return err
		}
	}
	var outputs []*outputFence
	if s := r.sessions[id]; s != nil {
		outputs = append(outputs, r.invalidateLocked(s)...)
	}
	r.mu.Unlock()
	stopOutputs(outputs)
	if r.actions != nil {
		r.actions.removeSession(id)
	}
	if r.onCall != nil {
		r.onCall.removeSession(id)
	}
	return nil
}
func (r *sessionRegistry) invalidateAll() {
	r.mu.Lock()
	r.closed = true
	r.invitation = nil
	var outputs []*outputFence
	ids := make([]string, 0, len(r.sessions))
	for _, s := range r.sessions {
		ids = append(ids, s.id)
		outputs = append(outputs, r.invalidateLocked(s)...)
	}
	r.mu.Unlock()
	stopOutputs(outputs)
	if r.actions != nil {
		for _, id := range ids {
			r.actions.removeSession(id)
		}
	}
	if r.onCall != nil {
		for _, id := range ids {
			r.onCall.removeSession(id)
		}
	}
}
func (r *sessionRegistry) invalidateLocked(s *companionSession) []*outputFence {
	if s.revoked {
		return nil
	}
	s.revoked = true
	s.outputStopped.Store(true)
	delete(r.sessions, s.id)
	delete(r.byToken, s.tokenHash)
	s.cancel()
	s.outputsMu.Lock()
	outputs := make([]*outputFence, 0, len(s.outputs))
	for output := range s.outputs {
		outputs = append(outputs, output)
	}
	s.outputsMu.Unlock()
	return outputs
}

func stopOutputs(outputs []*outputFence) {
	for _, output := range outputs {
		output.stopped.Store(true)
		// ResponseController interrupts blocked writes after registry admission is
		// closed; no registry mutex is held during this I/O operation.
		_ = output.controller.SetWriteDeadline(time.Now())
	}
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
	if s == nil || s.session == nil || s.session.outputStopped.Load() {
		return false
	}
	select {
	case <-s.ctx.Done():
		return false
	default:
		return true
	}
}

func (r *sessionRegistry) beginOutput(scope *requestScope, controller *http.ResponseController) (*outputFence, func(), bool) {
	if scope == nil || scope.session == nil {
		return nil, func() {}, true
	}
	r.mu.Lock()
	if scope.session.revoked || scope.session.outputStopped.Load() || !scope.alive() {
		r.mu.Unlock()
		return nil, nil, false
	}
	output := &outputFence{controller: controller}
	scope.session.outputsMu.Lock()
	if scope.session.outputStopped.Load() {
		scope.session.outputsMu.Unlock()
		r.mu.Unlock()
		return nil, nil, false
	}
	scope.session.outputs[output] = struct{}{}
	scope.session.outputsMu.Unlock()
	r.mu.Unlock()
	return output, func() {
		scope.session.outputsMu.Lock()
		delete(scope.session.outputs, output)
		scope.session.outputsMu.Unlock()
	}, true
}

func outputAllowed(scope *requestScope, output *outputFence) bool {
	return (scope == nil || scope.alive()) && (output == nil || !output.stopped.Load())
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

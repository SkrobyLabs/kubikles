package companion

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"kubikles/pkg/k8s"
)

// Only a verifier and the phone's management metadata cross a desktop restart.
// Invitations, raw cookies, CSRF tokens, streams and actions stay in memory.
type savedPairing struct {
	SessionSummary
	Binding   [32]byte `json:"binding"`
	TokenHash [32]byte `json:"tokenHash"`
}

// Keep each pairing in its own owner-only file. Revoking one phone never
// rewrites another phone's credentials. Use the same file checks as managed TLS.
type pairingStore struct {
	mu    sync.Mutex
	files *TrustStore
}

var errPairingStorage = errors.New("cannot access saved companion pairings. Check the private data folder and try again")

// NewDesktopService opts the desktop into persistent pairings. Constructing it
// never opens a listener. Tests and callers of NewService remain memory-only.
func NewDesktopService(assets fs.FS, client *k8s.Client, trust *TrustStore) *Service {
	s := NewService(assets, client)
	if trust != nil && trust.dir != "" {
		s.pairings = &pairingStore{files: NewTrustStore(trust.dir + "-pairings")}
	}
	return s
}

// Bind a verifier to the advertised HTTPS origin and its trust identity.
// Managed leaf renewal must not invalidate a phone that trusts the same root.
func pairingBinding(origin *url.URL, config *tls.Config, trust *TrustStore) ([32]byte, error) {
	cert := config.Certificates[0].Leaf
	if trust != nil {
		root, _, err := trust.loadRoot()
		if err != nil || cert.CheckSignatureFrom(root) != nil {
			return [32]byte{}, errors.New("cannot verify the saved companion certificate")
		}
		cert = root
	}
	return sha256.Sum256(append([]byte(origin.String()+"\x00"), cert.RawSubjectPublicKeyInfo...)), nil
}

func validPairingID(id string) bool {
	if len(id) != base64.RawURLEncoding.EncodedLen(32) {
		return false
	}
	b, err := base64.RawURLEncoding.Strict().DecodeString(id)
	return err == nil && len(b) == 32
}

func (p *pairingStore) load() ([]savedPairing, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := checkTrustDirectory(p.files.dir); errors.Is(err, os.ErrNotExist) {
		return nil, nil
	} else if err != nil {
		return nil, errPairingStorage
	}
	entries, err := os.ReadDir(p.files.dir)
	if err != nil {
		return nil, errPairingStorage
	}
	var saved []savedPairing
	for _, entry := range entries {
		id, ok := strings.CutSuffix(entry.Name(), ".json")
		if !ok || !validPairingID(id) {
			continue
		}
		data, err := p.files.readPrivate(entry.Name())
		var record savedPairing
		if err != nil || json.Unmarshal(data, &record) != nil || record.ID != id ||
			record.TokenHash == ([32]byte{}) || record.Binding == ([32]byte{}) || record.PairedAt.IsZero() {
			return nil, errPairingStorage
		}
		saved = append(saved, record)
	}
	sort.Slice(saved, func(i, j int) bool { return saved[i].PairedAt.Before(saved[j].PairedAt) })
	return saved, nil
}

func (p *pairingStore) save(record savedPairing, create bool) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !validPairingID(record.ID) {
		return errPairingStorage
	}
	if create {
		if err := os.MkdirAll(filepath.Dir(p.files.dir), 0700); err != nil {
			return errPairingStorage
		}
		if err := makeTrustDirectory(p.files.dir); err != nil && !errors.Is(err, os.ErrExist) {
			return errPairingStorage
		}
	}
	name := record.ID + ".json"
	// A delayed refresh must never recreate a deleted pairing.
	if _, err := os.Lstat(filepath.Join(p.files.dir, name)); (create && !errors.Is(err, os.ErrNotExist)) || (!create && err != nil) {
		return errPairingStorage
	}
	data, err := json.Marshal(record)
	if err != nil || p.files.writeAtomic(name, data) != nil {
		return errPairingStorage
	}
	return nil
}

func (p *pairingStore) remove(id string) error {
	if !validPairingID(id) {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := checkTrustDirectory(p.files.dir); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return errPairingStorage
	}
	if err := os.Remove(filepath.Join(p.files.dir, id+".json")); err != nil && !errors.Is(err, os.ErrNotExist) {
		return errPairingStorage
	}
	return nil
}

func (r *sessionRegistry) restorePairings(store *pairingStore, binding [32]byte) error {
	saved, err := store.load()
	if err != nil {
		return err
	}
	r.pairings, r.binding = store, binding
	for _, record := range saved {
		if record.Binding != binding {
			continue
		}
		if len(r.sessions) >= maxSessions || r.byToken[record.TokenHash] != nil {
			return errPairingStorage
		}
		csrf, csrfHash, err := r.randomToken()
		if err != nil {
			return errEntropy
		}
		ctx, cancel := context.WithCancel(r.epochCtx)
		s := &companionSession{
			id: record.ID, label: sanitizeDisplay(record.Label), browser: sanitizeDisplay(record.Browser),
			tokenHash: record.TokenHash, csrfToken: csrf, csrfHash: csrfHash,
			pairedAt: record.PairedAt, lastSeen: record.LastSeen, cookieExpiresAt: record.CookieExpiresAt,
			ctx: ctx, cancel: cancel, outputs: make(map[*outputFence]struct{}),
		}
		if r.kubeClient != nil {
			s.initialContext = r.kubeClient.GetCurrentContext()
		}
		r.sessions[s.id], r.byToken[s.tokenHash] = s, s
	}
	return nil
}

func (s *companionSession) summary() SessionSummary {
	return SessionSummary{ID: s.id, Label: s.label, Browser: s.browser, PairedAt: s.pairedAt, LastSeen: s.lastSeen, CookieExpiresAt: s.cookieExpiresAt}
}

func (r *sessionRegistry) savePairingLocked(s *companionSession, create bool) error {
	if r.pairings == nil {
		return nil
	}
	return r.pairings.save(savedPairing{SessionSummary: s.summary(), Binding: r.binding, TokenHash: s.tokenHash}, create)
}

func (r *sessionRegistry) forgetPairings() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	r.invitation = nil
	var failure error
	for id := range r.sessions {
		if err := r.pairings.remove(id); err != nil {
			failure = err
		}
	}
	return failure
}

// Limit writes to private storage even when a phone reconnects repeatedly.
// Failure to refresh metadata leaves the existing verifier and cookie intact.
func (r *sessionRegistry) renewCookie(s *companionSession) time.Time {
	r.mu.Lock()
	defer r.mu.Unlock()
	if s.revoked {
		return time.Time{}
	}
	now := r.now()
	if now.Add(sessionCookieLifetime - 24*time.Hour).Before(s.cookieExpiresAt) {
		return time.Time{}
	}
	previous := s.cookieExpiresAt
	s.cookieExpiresAt = now.Add(sessionCookieLifetime)
	if err := r.savePairingLocked(s, false); err != nil {
		s.cookieExpiresAt = previous
		return time.Time{}
	}
	return now
}

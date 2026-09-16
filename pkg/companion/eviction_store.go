package companion

import (
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"sync"
	"time"
)

const (
	evictionPreviewTTL  = time.Minute
	evictionRecordTTL   = 10 * time.Minute
	maxEvictionPreviews = 8
	maxEvictionRecords  = 128
)

var (
	errPreviewUnavailable = errors.New("preview unavailable")
	errPreviewConsumed    = errors.New("preview consumed")
	errRequestConflict    = errors.New("request id conflict")
	errActionInProgress   = errors.New("action in progress")
	errActionLimit        = errors.New("action limit")
)

type storedEvictionPreview struct {
	sessionID string
	hash      [32]byte
	expiresAt time.Time
	preview   EvictionPreview
	direct    *EvictionOwner
	consumed  bool
}

type evictionResult struct {
	status     int
	body       any
	retryAfter int
}

type evictionRecord struct {
	sessionID, requestID string
	token                [32]byte
	terminal             bool
	expiresAt            time.Time
	result               evictionResult
}

// evictionStore owns only session-local confirmation and request-id state. It
// deliberately holds no Kubernetes client or request context while locked.
type evictionStore struct {
	mu       sync.Mutex
	now      func() time.Time
	entropy  io.Reader
	previews map[[32]byte]*storedEvictionPreview
	records  map[string]*evictionRecord
}

func newEvictionStore(now func() time.Time, entropy io.Reader) *evictionStore {
	return &evictionStore{now: now, entropy: entropy, previews: make(map[[32]byte]*storedEvictionPreview), records: make(map[string]*evictionRecord)}
}

func actionRecordKey(sessionID, requestID string) string { return sessionID + "\x00" + requestID }
func (s *evictionStore) purgeLocked(now time.Time) {
	for hash, preview := range s.previews {
		if !preview.consumed && !now.Before(preview.expiresAt) {
			delete(s.previews, hash)
		}
	}
	for key, record := range s.records {
		if record.terminal && !now.Before(record.expiresAt) {
			delete(s.records, key)
			delete(s.previews, record.token)
		}
	}
}
func (s *evictionStore) create(sessionID string, preview EvictionPreview, direct *EvictionOwner) (EvictionPreview, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	s.purgeLocked(now)
	count := 0
	for _, candidate := range s.previews {
		if candidate.sessionID == sessionID && !candidate.consumed {
			count++
		}
	}
	if count >= maxEvictionPreviews {
		return EvictionPreview{}, errActionLimit
	}
	bytes := make([]byte, 32)
	if _, err := io.ReadFull(s.entropy, bytes); err != nil {
		return EvictionPreview{}, errEntropy
	}
	token := base64.RawURLEncoding.EncodeToString(bytes)
	hash := sha256.Sum256([]byte(token))
	preview.PreviewToken = token
	preview.ExpiresAt = now.UTC().Add(evictionPreviewTTL).Format(time.RFC3339)
	s.previews[hash] = &storedEvictionPreview{sessionID: sessionID, hash: hash, expiresAt: now.Add(evictionPreviewTTL), preview: preview, direct: cloneEvictionOwner(direct)}
	return preview, nil
}
func (s *evictionStore) reserve(sessionID, token, requestID string) (*storedEvictionPreview, *evictionRecord, *evictionResult, error) {
	hash := sha256.Sum256([]byte(token))
	s.mu.Lock()
	defer s.mu.Unlock()
	s.purgeLocked(s.now())
	key := actionRecordKey(sessionID, requestID)
	if record := s.records[key]; record != nil {
		if record.token != hash {
			return nil, nil, nil, errRequestConflict
		}
		if record.terminal {
			result := record.result
			return nil, record, &result, nil
		}
		return nil, record, nil, errActionInProgress
	}
	preview := s.previews[hash]
	if preview == nil || preview.sessionID != sessionID {
		return nil, nil, nil, errPreviewUnavailable
	}
	if preview.consumed {
		return nil, nil, nil, errPreviewConsumed
	}
	if !s.now().Before(preview.expiresAt) {
		delete(s.previews, hash)
		return nil, nil, nil, errPreviewUnavailable
	}
	count := 0
	for _, candidate := range s.records {
		if candidate.sessionID == sessionID {
			count++
		}
	}
	if count >= maxEvictionRecords {
		return nil, nil, nil, errActionLimit
	}
	preview.consumed = true
	record := &evictionRecord{sessionID: sessionID, requestID: requestID, token: hash}
	s.records[key] = record
	return preview, record, nil, nil
}
func (s *evictionStore) complete(record *evictionRecord, result evictionResult) {
	if record == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.records[actionRecordKey(record.sessionID, record.requestID)] != record {
		return
	}
	record.result = result
	record.terminal = true
	record.expiresAt = s.now().Add(evictionRecordTTL)
}
func (s *evictionStore) removeSession(sessionID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for hash, preview := range s.previews {
		if preview.sessionID == sessionID {
			delete(s.previews, hash)
		}
	}
	for key, record := range s.records {
		if record.sessionID == sessionID {
			delete(s.records, key)
		}
	}
}
func cloneEvictionOwner(value *EvictionOwner) *EvictionOwner {
	if value == nil {
		return nil
	}
	copy := *value
	return &copy
}

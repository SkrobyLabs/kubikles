package companion

import (
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"sync"
	"time"

	"kubikles/pkg/resourceactions"
)

const (
	actionPreviewTTL  = time.Minute
	actionRecordTTL   = 10 * time.Minute
	maxActionPreviews = 8
	maxActionRecords  = 128
)

type actionPlan struct {
	kind              string
	identity          ResourceIdentity
	actionID          string
	mode              string
	label             string
	summary           string
	target            ActionTarget
	currentReplicas   *int32
	requestedReplicas *int32
	provider          resourceactions.Plan
}

type storedActionPreview struct {
	sessionID string
	hash      [32]byte
	expiresAt time.Time
	plan      actionPlan
	consumed  bool
}
type storedActionSelection struct {
	sessionID string
	hash      [32]byte
	expiresAt time.Time
	identity  ResourceIdentity
	actionID  string
	mode      string
	label     string
	summary   string
	plan      resourceactions.Plan
}
type actionRecord struct {
	sessionID, requestID string
	token                [32]byte
	terminal             bool
	expiresAt            time.Time
	outcome              ActionOutcome
}

// actionStore is deliberately independent of evictionStore. On-call action
// previews carry a trusted provider plan and must not alter eviction behavior.
type actionStore struct {
	mu         sync.Mutex
	now        func() time.Time
	entropy    io.Reader
	previews   map[[32]byte]*storedActionPreview
	selections map[[32]byte]*storedActionSelection
	records    map[string]*actionRecord
}

func newActionStore(now func() time.Time, entropy io.Reader) *actionStore {
	return &actionStore{now: now, entropy: entropy, previews: map[[32]byte]*storedActionPreview{}, selections: map[[32]byte]*storedActionSelection{}, records: map[string]*actionRecord{}}
}
func (s *actionStore) tokenLocked() (string, [32]byte, error) {
	bytes := make([]byte, 32)
	if _, err := io.ReadFull(s.entropy, bytes); err != nil {
		return "", [32]byte{}, err
	}
	token := base64.RawURLEncoding.EncodeToString(bytes)
	return token, sha256.Sum256([]byte(token)), nil
}
func (s *actionStore) purgeLocked(now time.Time) {
	for key, value := range s.previews {
		if !value.consumed && !now.Before(value.expiresAt) {
			delete(s.previews, key)
		}
	}
	for key, value := range s.selections {
		if !now.Before(value.expiresAt) {
			delete(s.selections, key)
		}
	}
	for key, value := range s.records {
		if value.terminal && !now.Before(value.expiresAt) {
			delete(s.records, key)
			delete(s.previews, value.token)
		}
	}
}
func (s *actionStore) pendingLocked(sessionID string) int {
	n := 0
	for _, p := range s.previews {
		if p.sessionID == sessionID && !p.consumed {
			n++
		}
	}
	for _, p := range s.selections {
		if p.sessionID == sessionID {
			n++
		}
	}
	return n
}
func (s *actionStore) create(sessionID string, plan actionPlan) (ActionPreview, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	s.purgeLocked(now)
	if s.pendingLocked(sessionID) >= maxActionPreviews {
		return ActionPreview{}, errActionLimit
	}
	token, hash, err := s.tokenLocked()
	if err != nil {
		return ActionPreview{}, err
	}
	p := &storedActionPreview{sessionID: sessionID, hash: hash, expiresAt: now.Add(actionPreviewTTL), plan: plan}
	s.previews[hash] = p
	return previewFromPlan(plan, token, now.Add(actionPreviewTTL)), nil
}
func (s *actionStore) createSelection(sessionID string, identity ResourceIdentity, actionID, mode, label, summary string, plan resourceactions.Plan) (ActionPreview, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	s.purgeLocked(now)
	if s.pendingLocked(sessionID) >= maxActionPreviews || len(plan.Targets) > 100 {
		return ActionPreview{}, errActionLimit
	}
	token, hash, err := s.tokenLocked()
	if err != nil {
		return ActionPreview{}, err
	}
	s.selections[hash] = &storedActionSelection{sessionID: sessionID, hash: hash, expiresAt: now.Add(actionPreviewTTL), identity: identity, actionID: actionID, mode: mode, label: label, summary: summary, plan: plan}
	targets := make([]ActionTarget, 0, len(plan.Targets))
	for _, target := range plan.Targets {
		targets = append(targets, actionTargetFromProvider(target))
	}
	return ActionPreview{Identity: identity, ActionID: actionID, Mode: mode, Label: label, Summary: summary, Targets: targets, RequiresSelection: true, SelectionToken: token, ExpiresAt: now.UTC().Add(actionPreviewTTL).Format(time.RFC3339)}, nil
}
func (s *actionStore) selectTarget(sessionID, token, targetUID string, identity ResourceIdentity, actionID, mode string) (actionPlan, error) {
	hash := sha256.Sum256([]byte(token))
	s.mu.Lock()
	defer s.mu.Unlock()
	s.purgeLocked(s.now())
	selection := s.selections[hash]
	if selection == nil || selection.sessionID != sessionID || selection.identity != identity || selection.actionID != actionID || selection.mode != mode {
		return actionPlan{}, errPreviewUnavailable
	}
	for _, target := range selection.plan.Targets {
		if target.UID == targetUID {
			plan := selection.plan
			plan.Targets = []resourceactions.Target{target}
			delete(s.selections, hash)
			return actionPlan{kind: "provider", identity: identity, actionID: actionID, mode: mode, label: selection.label, summary: selection.summary, target: actionTargetFromProvider(target), provider: plan}, nil
		}
	}
	return actionPlan{}, errPreviewUnavailable
}
func (s *actionStore) reserve(sessionID, token, requestID string) (*storedActionPreview, *actionRecord, *ActionOutcome, error) {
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
			result := record.outcome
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
	for _, item := range s.records {
		if item.sessionID == sessionID {
			count++
		}
	}
	if count >= maxActionRecords {
		return nil, nil, nil, errActionLimit
	}
	preview.consumed = true
	record := &actionRecord{sessionID: sessionID, requestID: requestID, token: hash, outcome: ActionOutcome{RequestID: requestID, Outcome: "pending", Identity: preview.plan.identity, Target: preview.plan.target, ActionID: preview.plan.actionID, Label: preview.plan.label, Message: "Request is in progress; acceptance is not yet confirmed.", CheckedAt: s.now().UTC().Format(time.RFC3339)}}
	s.records[key] = record
	return preview, record, nil, nil
}
func (s *actionStore) complete(record *actionRecord, outcome ActionOutcome) {
	if record == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.records[actionRecordKey(record.sessionID, record.requestID)] != record {
		return
	}
	record.outcome, record.terminal, record.expiresAt = outcome, true, s.now().Add(actionRecordTTL)
}
func (s *actionStore) result(sessionID, requestID string) (ActionOutcome, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.purgeLocked(s.now())
	record := s.records[actionRecordKey(sessionID, requestID)]
	if record == nil {
		return ActionOutcome{}, false
	}
	return record.outcome, true
}
func (s *actionStore) removeSession(sessionID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for key, value := range s.previews {
		if value.sessionID == sessionID {
			delete(s.previews, key)
		}
	}
	for key, value := range s.selections {
		if value.sessionID == sessionID {
			delete(s.selections, key)
		}
	}
	for key, value := range s.records {
		if value.sessionID == sessionID {
			delete(s.records, key)
		}
	}
}
func previewFromPlan(plan actionPlan, token string, expiry time.Time) ActionPreview {
	preview := ActionPreview{Identity: plan.identity, ActionID: plan.actionID, Mode: plan.mode, Label: plan.label, Summary: plan.summary, Allowed: true, PreviewToken: token, ExpiresAt: expiry.UTC().Format(time.RFC3339), Targets: []ActionTarget{plan.target}, CurrentReplicas: plan.currentReplicas}
	if plan.requestedReplicas != nil {
		copy := *plan.requestedReplicas
		preview.RequestedReplicas = &copy
	}
	return preview
}
func actionTargetFromProvider(target resourceactions.Target) ActionTarget {
	return ActionTarget{Identity: ResourceIdentity{Context: target.Context, Group: target.Group, Version: target.Version, Resource: target.Resource, Namespace: target.Namespace, Name: target.Name, UID: target.UID}, Kind: target.Kind, Pending: target.Pending}
}

var errInvalidAction = errors.New("invalid action")

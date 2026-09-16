package companion

import (
	"context"
	"crypto/rand"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestInvitationExchange(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	origin, _ := parseAdvertisedOrigin("https://phone.example:8443")
	registry := newSessionRegistry(func() time.Time { return now }, rand.Reader, nil, context.Background())
	first, err := registry.createInvitation(origin)
	if err != nil {
		t.Fatal(err)
	}
	second, err := registry.createInvitation(origin)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := registry.exchange(strings.TrimPrefix(first.URL, origin.String()+"/companion/#pair="), "", ""); !errors.Is(err, errInvitationUnavailable) {
		t.Fatalf("replaced invitation error = %v", err)
	}
	token := strings.TrimPrefix(second.URL, origin.String()+"/companion/#pair=")
	var successes int
	var mu sync.Mutex
	var group sync.WaitGroup
	for range 20 {
		group.Add(1)
		go func() {
			defer group.Done()
			if _, _, err := registry.exchange(token, "", ""); err == nil {
				mu.Lock()
				successes++
				mu.Unlock()
			}
		}()
	}
	group.Wait()
	if successes != 1 || len(registry.listSessions()) != 1 {
		t.Fatalf("atomic exchanges successes=%d sessions=%d", successes, len(registry.listSessions()))
	}
	third, _ := registry.createInvitation(origin)
	now = now.Add(invitationTTL)
	if _, _, err := registry.exchange(strings.TrimPrefix(third.URL, origin.String()+"/companion/#pair="), "", ""); !errors.Is(err, errInvitationUnavailable) {
		t.Fatalf("expiry boundary error = %v", err)
	}
}

func TestAdmissionRevokeRace(t *testing.T) {
	origin, _ := parseAdvertisedOrigin("https://phone.example:8443")
	registry := newSessionRegistry(time.Now, rand.Reader, nil, context.Background())
	invite, _ := registry.createInvitation(origin)
	a, _, err := registry.exchange(strings.TrimPrefix(invite.URL, origin.String()+"/companion/#pair="), "A", "")
	if err != nil {
		t.Fatal(err)
	}
	invite, _ = registry.createInvitation(origin)
	b, _, err := registry.exchange(strings.TrimPrefix(invite.URL, origin.String()+"/companion/#pair="), "B", "")
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := mergeContexts(context.Background(), a.ctx)
	defer stop()
	scope := &requestScope{session: a, ctx: ctx, registry: registry}
	ctx = context.WithValue(context.WithValue(ctx, sessionContextKey{}, scope), registryContextKey{}, registry)
	for range maxStreams {
		if _, err := acquireStream(ctx); err != nil {
			t.Fatalf("acquire stream: %v", err)
		}
	}
	if _, err := acquireStream(ctx); !errors.Is(err, errCapacity) {
		t.Fatalf("fifth stream error = %v", err)
	}
	registry.revoke(a.id)
	select {
	case <-ctx.Done():
	case <-time.After(time.Second):
		t.Fatal("revoked request was not cancelled")
	}
	select {
	case <-b.ctx.Done():
		t.Fatal("revoking A cancelled B")
	default:
	}
}

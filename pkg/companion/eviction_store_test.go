package companion

import (
	"bytes"
	"net/http"
	"sync"
	"testing"
	"time"
)

func TestEvictionStoreExpirySessionsAndReplay(t *testing.T) {
	now := time.Date(2026, 9, 16, 12, 0, 0, 0, time.UTC)
	store := newEvictionStore(func() time.Time { return now }, bytes.NewReader(bytes.Repeat([]byte{7}, 4096)))
	preview, err := store.create("one", EvictionPreview{Allowed: true}, nil)
	if err != nil || preview.PreviewToken == "" || preview.ExpiresAt != now.Add(time.Minute).Format(time.RFC3339) {
		t.Fatalf("preview=%+v err=%v", preview, err)
	}
	if _, _, _, err := store.reserve("two", preview.PreviewToken, "request"); err != errPreviewUnavailable {
		t.Fatalf("cross session err=%v", err)
	}
	now = now.Add(time.Minute - time.Nanosecond)
	_, record, replay, err := store.reserve("one", preview.PreviewToken, "request")
	if err != nil || record == nil || replay != nil {
		t.Fatalf("reserve record=%v replay=%v err=%v", record, replay, err)
	}
	store.complete(record, evictionResult{status: http.StatusAccepted, body: "safe"})
	_, _, replay, err = store.reserve("one", preview.PreviewToken, "request")
	if err != nil || replay == nil || replay.status != http.StatusAccepted || replay.body != "safe" {
		t.Fatalf("replay=%+v err=%v", replay, err)
	}
	if _, _, _, err := store.reserve("one", preview.PreviewToken, "other"); err != errPreviewConsumed {
		t.Fatalf("consumed err=%v", err)
	}
	now = now.Add(10 * time.Minute)
	if _, _, _, err := store.reserve("one", preview.PreviewToken, "request"); err != errPreviewUnavailable {
		t.Fatalf("expired tombstone err=%v", err)
	}
}

func TestEvictionStoreCapacityAndLateCleanup(t *testing.T) {
	entropy := make([]byte, 16384)
	for i := range entropy {
		entropy[i] = byte(i)
	}
	store := newEvictionStore(time.Now, bytes.NewReader(entropy))
	var first EvictionPreview
	for i := 0; i < maxEvictionPreviews; i++ {
		preview, err := store.create("one", EvictionPreview{Allowed: true}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			first = preview
		}
	}
	if _, err := store.create("one", EvictionPreview{Allowed: true}, nil); err != errActionLimit {
		t.Fatalf("preview capacity=%v", err)
	}
	store.removeSession("one")
	if _, _, _, err := store.reserve("one", first.PreviewToken, "request"); err != errPreviewUnavailable {
		t.Fatalf("cleanup=%v", err)
	}
	preview, err := store.create("two", EvictionPreview{Allowed: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, record, _, err := store.reserve("two", preview.PreviewToken, "request")
	if err != nil {
		t.Fatal(err)
	}
	store.removeSession("two")
	store.complete(record, evictionResult{status: 200, body: "late"})
	if _, _, _, err := store.reserve("two", preview.PreviewToken, "request"); err != errPreviewUnavailable {
		t.Fatalf("late completion recreated state: %v", err)
	}
}

func TestEvictionStoreConcurrentReservationIsSingleUse(t *testing.T) {
	store := newEvictionStore(time.Now, bytes.NewReader(bytes.Repeat([]byte{3}, 16384)))
	preview, err := store.create("one", EvictionPreview{Allowed: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	accepted := 0
	var mu sync.Mutex
	for i := 0; i < 48; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, _, _, err := store.reserve("one", preview.PreviewToken, "request-"+string(rune('a'+i)))
			if err == nil {
				mu.Lock()
				accepted++
				mu.Unlock()
			}
		}(i)
	}
	wg.Wait()
	if accepted != 1 {
		t.Fatalf("reservations=%d", accepted)
	}
}

package companion

import (
	"bytes"
	"crypto/sha256"
	"net/http"
	"strconv"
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

func TestEvictionStoreBoundariesConflictsAndRecordCapacity(t *testing.T) {
	now := time.Date(2026, 9, 16, 12, 0, 0, 0, time.UTC)
	entropy := make([]byte, 32*300)
	for block := 0; block < len(entropy)/32; block++ {
		entropy[block*32], entropy[block*32+1] = byte(block), byte(block>>8)
	}
	store := newEvictionStore(func() time.Time { return now }, bytes.NewReader(entropy))
	expiring, err := store.create("one", EvictionPreview{Allowed: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	now = now.Add(evictionPreviewTTL)
	if _, _, _, err := store.reserve("one", expiring.PreviewToken, "expired"); err != errPreviewUnavailable {
		t.Fatalf("exact expiry err=%v", err)
	}
	first, err := store.create("one", EvictionPreview{Allowed: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	second, err := store.create("one", EvictionPreview{Allowed: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, record, replay, err := store.reserve("one", first.PreviewToken, "same")
	if err != nil || record == nil || replay != nil {
		t.Fatalf("initial reservation record=%v replay=%v err=%v", record, replay, err)
	}
	if _, active, _, err := store.reserve("one", first.PreviewToken, "same"); err != errActionInProgress || active != record {
		t.Fatalf("in-flight record=%v err=%v", active, err)
	}
	if _, _, _, err := store.reserve("one", second.PreviewToken, "same"); err != errRequestConflict {
		t.Fatalf("request id reused with a different token err=%v", err)
	}
	store.complete(record, evictionResult{status: http.StatusOK, body: "done"})
	for i := 1; i < maxEvictionRecords; i++ {
		preview, err := store.create("one", EvictionPreview{Allowed: true}, nil)
		if err != nil {
			t.Fatal(err)
		}
		_, record, _, err := store.reserve("one", preview.PreviewToken, "record-"+strconv.Itoa(i))
		if err != nil {
			t.Fatal(err)
		}
		store.complete(record, evictionResult{status: http.StatusOK})
	}
	blocked, err := store.create("one", EvictionPreview{Allowed: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := store.reserve("one", blocked.PreviewToken, "over-capacity"); err != errActionLimit {
		t.Fatalf("record capacity err=%v", err)
	}
	if stored := store.previews[sha256.Sum256([]byte(blocked.PreviewToken))]; stored == nil || stored.consumed {
		t.Fatalf("capacity rejection consumed preview: %#v", stored)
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

func TestEvictionStoreConcurrentSameAndDifferentRequestIDs(t *testing.T) {
	entropy := make([]byte, 16384)
	for block := 0; block < len(entropy)/32; block++ {
		entropy[block*32], entropy[block*32+1] = byte(block), byte(block>>8)
	}
	store := newEvictionStore(time.Now, bytes.NewReader(entropy))
	for _, test := range []struct {
		name      string
		requestID func(int) string
		want      error
	}{
		{"same request id", func(int) string { return "same" }, errActionInProgress},
		{"different request ids", func(i int) string { return "different-" + strconv.Itoa(i) }, errPreviewConsumed},
	} {
		t.Run(test.name, func(t *testing.T) {
			preview, err := store.create("one", EvictionPreview{Allowed: true}, nil)
			if err != nil {
				t.Fatal(err)
			}
			var wg sync.WaitGroup
			var mu sync.Mutex
			successes := 0
			errors := map[error]int{}
			for i := 0; i < 24; i++ {
				wg.Add(1)
				go func(i int) {
					defer wg.Done()
					_, _, _, err := store.reserve("one", preview.PreviewToken, test.requestID(i))
					mu.Lock()
					defer mu.Unlock()
					if err == nil {
						successes++
					} else {
						errors[err]++
					}
				}(i)
			}
			wg.Wait()
			if successes != 1 || errors[test.want] != 23 {
				t.Fatalf("successes=%d errors=%v", successes, errors)
			}
		})
	}
}

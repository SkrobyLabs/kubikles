package companion

import (
	"bytes"
	"sync"
	"testing"
	"time"

	"kubikles/pkg/resourceactions"
)

func TestActionStoreBindsPreviewAndResultToSession(t *testing.T) {
	now := time.Date(2026, 10, 4, 12, 0, 0, 0, time.UTC)
	store := newActionStore(func() time.Time { return now }, bytes.NewReader(bytes.Repeat([]byte{7}, 4096)))
	plan := actionPlan{identity: ResourceIdentity{UID: "source"}, actionID: "workload.restart", mode: "single", label: "Restart", target: ActionTarget{Identity: ResourceIdentity{UID: "source"}}}
	preview, err := store.create("one", plan)
	if err != nil || !preview.Allowed || preview.PreviewToken == "" {
		t.Fatalf("preview=%#v err=%v", preview, err)
	}
	if _, _, _, err := store.reserve("two", preview.PreviewToken, "request"); err != errPreviewUnavailable {
		t.Fatalf("cross-session reserve error=%v", err)
	}
	stored, record, replay, err := store.reserve("one", preview.PreviewToken, "request")
	if err != nil || stored == nil || record == nil || replay != nil {
		t.Fatalf("first reserve stored=%#v record=%#v replay=%#v err=%v", stored, record, replay, err)
	}
	if _, _, _, err := store.reserve("one", preview.PreviewToken, "other"); err != errPreviewConsumed {
		t.Fatalf("changed request error=%v", err)
	}
	outcome := ActionOutcome{RequestID: "request", Outcome: "accepted"}
	store.complete(record, outcome)
	if _, _, replay, err := store.reserve("one", preview.PreviewToken, "request"); err != nil || replay == nil || replay.Outcome != "accepted" {
		t.Fatalf("replay=%#v err=%v", replay, err)
	}
	if got, found := store.result("two", "request"); found || got.Outcome != "" {
		t.Fatalf("cross-session result=%#v found=%v", got, found)
	}
	store.removeSession("one")
	if _, found := store.result("one", "request"); found {
		t.Fatal("revoked session retained action result")
	}
}

func TestActionStoreConcurrentReserveAllowsOnlyOneDispatch(t *testing.T) {
	now := time.Date(2026, 10, 4, 12, 0, 0, 0, time.UTC)
	store := newActionStore(func() time.Time { return now }, bytes.NewReader(bytes.Repeat([]byte{4}, 4096)))
	preview, err := store.create("one", actionPlan{identity: ResourceIdentity{UID: "source"}, target: ActionTarget{Identity: ResourceIdentity{UID: "source"}}})
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	results := make(chan error, 2)
	var group sync.WaitGroup
	for range 2 {
		group.Add(1)
		go func() {
			defer group.Done()
			<-start
			_, record, _, reserveErr := store.reserve("one", preview.PreviewToken, "request")
			if reserveErr == nil && record == nil {
				reserveErr = errPreviewUnavailable
			}
			results <- reserveErr
		}()
	}
	close(start)
	group.Wait()
	close(results)
	var reserved, inProgress int
	for reserveErr := range results {
		if reserveErr == nil {
			reserved++
		} else if reserveErr == errActionInProgress {
			inProgress++
		} else {
			t.Fatalf("reserve error=%v", reserveErr)
		}
	}
	if reserved != 1 || inProgress != 1 {
		t.Fatalf("reserved=%d inProgress=%d", reserved, inProgress)
	}
}

func resourcePlanForTest(identity ResourceIdentity) resourceactions.Plan {
	return resourceactions.Plan{Source: resourceactions.ResourceRef{Context: identity.Context, UID: identity.UID}, Targets: []resourceactions.Target{{ResourceRef: resourceactions.ResourceRef{Context: identity.Context, UID: "target"}, Kind: "Pod"}}}
}

func TestActionStoreSelectionDoesNotAcceptClientTarget(t *testing.T) {
	now := time.Date(2026, 10, 4, 12, 0, 0, 0, time.UTC)
	store := newActionStore(func() time.Time { return now }, bytes.NewReader(bytes.Repeat([]byte{9}, 4096)))
	identity := ResourceIdentity{Context: "ctx", UID: "source", ResourceVersion: "1"}
	provider := resourcePlanForTest(identity)
	preview, err := store.createSelection("one", identity, "operator.restart", "pods", "Restart", "one target", provider)
	if err != nil || !preview.RequiresSelection || preview.Allowed || len(preview.Targets) != 1 {
		t.Fatalf("preview=%#v err=%v", preview, err)
	}
	if _, err := store.selectTarget("one", preview.SelectionToken, "forged", identity, "operator.restart", "pods"); err != errPreviewUnavailable {
		t.Fatalf("forged selection error=%v", err)
	}
	plan, err := store.selectTarget("one", preview.SelectionToken, "target", identity, "operator.restart", "pods")
	if err != nil || len(plan.provider.Targets) != 1 || plan.provider.Targets[0].UID != "target" {
		t.Fatalf("plan=%#v err=%v", plan, err)
	}
}

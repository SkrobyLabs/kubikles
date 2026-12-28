package k8s

import (
	"strings"
	"testing"
)

func TestDiffHidesServerFieldsAndMaskedSecrets(t *testing.T) {
	left := "kind: Secret\nmetadata:\n  uid: demo\n  annotations:\n    kubectl.kubernetes.io/last-applied-configuration: never-copy\n    other: private\ndata:\n  same: shared\n  changed: before\n"
	right := strings.Replace(left, "before", "after", 1)
	a, b, err := maskDiffValues(normalizeYAMLForDiff(left, defaultIgnoreFields), normalizeYAMLForDiff(right, defaultIgnoreFields), DiffRequest{SourceKind: "secret", TargetKind: "Secret"})
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range []string{"uid:", "last-applied", "never-copy", "private", "shared", "before", "after"} {
		if strings.Contains(a+b, v) {
			t.Errorf("exposed %q", v)
		}
	}
	got := computeStructuredChanges(a, b)
	if len(got) != 1 || got[0].Path != "data.changed" {
		t.Fatalf("wanted a single masked change, got %v", got)
	}
	if gvr, ns := kindToGVRForDiff("PVC"); gvr.Resource != "persistentvolumeclaims" || !ns {
		t.Fatal("invalid PVC selector")
	}
}

func TestDiffKeepsSharedLinesAligned(t *testing.T) {
	got := generateUnifiedDiffOutput("one\ntwo\n", "one\ninsert\ntwo\n", "left", "right")
	if !strings.Contains(got, " one\n+insert\n two\n") {
		t.Fatalf("unexpected diff %s", got)
	}
}

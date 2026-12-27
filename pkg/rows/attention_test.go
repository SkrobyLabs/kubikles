package rows

import (
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"

	"kubikles/pkg/store"
)

// Exercise the filter sent by ResourceList.viewMode.test on real row cells,
// including compound conditions in the live Go-backed view.
func TestNodeAttentionFilter(t *testing.T) {
	pattern := "NotReady|Pressure|Unavailable|SchedulingDisabled"
	pred, _, err := compileColumnFilters(nodesSpec(), []ColumnFilterSpec{{Col: "conditions", Type: "regex", Pattern: &pattern}})
	if err != nil || pred == nil {
		t.Fatalf("compile attention filter: %v", err)
	}
	for _, tc := range []struct {
		conditions []corev1.NodeConditionType
		want       bool
	}{
		{[]corev1.NodeConditionType{corev1.NodeReady}, false},
		{nil, true},
		{[]corev1.NodeConditionType{corev1.NodeReady, corev1.NodeMemoryPressure}, true},
		{[]corev1.NodeConditionType{corev1.NodeDiskPressure, corev1.NodeNetworkUnavailable}, true},
	} {
		n := &corev1.Node{}
		for _, c := range tc.conditions {
			n.Status.Conditions = append(n.Status.Conditions, corev1.NodeCondition{Type: c, Status: corev1.ConditionTrue})
		}
		row := NewRow(&store.Entry{Obj: n}, nil, time.Now())
		if got := pred(&row); got != tc.want {
			t.Errorf("conditions %v: got %v, want %v", tc.conditions, got, tc.want)
		}
	}
}

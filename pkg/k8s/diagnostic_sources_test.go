package k8s

import (
	"context"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	kt "k8s.io/client-go/testing"
)

func TestDiagnosticSourcesKeepPartialResults(t *testing.T) {
	now := metav1.NewTime(time.Now().UTC().Truncate(time.Second))
	pod := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: "test", Name: "reader"},
		Spec:   corev1.PodSpec{Containers: []corev1.Container{{Name: "app"}}},
		Status: corev1.PodStatus{ContainerStatuses: []corev1.ContainerStatus{{Name: "app", RestartCount: 3, LastTerminationState: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{FinishedAt: now, Reason: "OOMKilled", ExitCode: 137}}}, {Name: "worker", RestartCount: 1}}}}
	cs := fake.NewSimpleClientset(pod)
	client := &Client{clientset: cs, currentContext: "test"}
	ref := resourceRef{Kind: "Pod", Namespace: "test", Name: pod.Name}
	rows := recentPodActivity(context.Background(), cs, ref, now.Add(-time.Minute), false)
	if len(rows) != 2 || rows[0].EntryType != "restart" || rows[0].Container != "app" || !rows[0].Timestamp.Equal(now.Time) || rows[1].EntryType != "gap" {
		t.Fatalf("unexpected restart evidence %+v", rows)
	}
	for _, action := range cs.Actions() {
		if action.GetSubresource() == "log" {
			t.Fatal("read logs without permission")
		}
	}
	cs.PrependReactor("list", "events", func(a kt.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(corev1.Resource("events"), "", nil)
	})
	gaps := client.getEventsForResource(context.Background(), cs, ref, now.Time)
	if len(gaps) != 1 || gaps[0].Message != "Events denied" {
		t.Fatalf("missing access warning %+v", gaps)
	}
	entries, err := client.GetMultiPodLogsBatch(MultiLogRequest{Namespace: "test", PodNames: []string{"missing", "reader"}})
	if err != nil || len(entries) != 2 || entries[0].SourceState != "missing" || entries[1].Namespace != "test" || entries[1].Container != "app" {
		t.Fatalf("got %+v, %v", entries, err)
	}
}

func TestTimelineShortRFC3339(t *testing.T) {
	at, content := parseLogTimestamp("2026-04-24T11:12:00Z panic")
	if at.IsZero() || content != "panic" {
		t.Fatal(at, content)
	}
}

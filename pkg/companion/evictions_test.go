package companion

import (
	"context"
	"errors"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"kubikles/pkg/k8s"
)

func TestEvictionResultMappingsKeepTerminalErrorsNonRetryable(t *testing.T) {
	type expected struct {
		status     int
		code       string
		retryAfter int
	}
	for name, test := range map[string]struct {
		result evictionResult
		want   expected
	}{
		"forbidden":             {dispatchEvictionResult(apierrors.NewForbidden(schema.GroupResource{Resource: "pods"}, "pod", errors.New("denied"))), expected{403, "cluster_forbidden", 0}},
		"pdb retry-after":       {dispatchEvictionResult(apierrors.NewTooManyRequests("PDB", 9)), expected{429, "eviction_refused", 9}},
		"conflict":              {dispatchEvictionResult(apierrors.NewConflict(schema.GroupResource{Resource: "pods"}, "pod", errors.New("changed"))), expected{409, "stale_resource", 0}},
		"not found":             {dispatchEvictionResult(apierrors.NewNotFound(schema.GroupResource{Resource: "pods"}, "pod")), expected{409, "stale_resource", 0}},
		"bad request":           {dispatchEvictionResult(apierrors.NewBadRequest("rejected")), expected{400, "eviction_rejected", 0}},
		"connection closed":     {dispatchEvictionResult(errors.New("connection closed after body")), expected{503, "eviction_outcome_unknown", 0}},
		"timeout":               {dispatchEvictionResult(context.DeadlineExceeded), expected{503, "eviction_outcome_unknown", 0}},
		"server error":          {dispatchEvictionResult(errors.New("server 500")), expected{503, "eviction_outcome_unknown", 0}},
		"preflight unavailable": {preflightEvictionResult(errors.New("connection refused")), expected{503, "cluster_unavailable", 0}},
	} {
		t.Run(name, func(t *testing.T) {
			got := test.result.body.(map[string]APIError)["error"]
			if test.result.status != test.want.status || got.Code != test.want.code || got.Retryable || test.result.retryAfter != test.want.retryAfter {
				t.Fatalf("result=%+v error=%+v want=%+v", test.result, got, test.want)
			}
		})
	}
}

func controllerOwner(kind, name, uid string) metav1.OwnerReference {
	yes := true
	return metav1.OwnerReference{Kind: kind, Name: name, UID: types.UID(uid), Controller: &yes}
}

func TestClassifyEvictionOwnershipAndExclusions(t *testing.T) {
	client := fake.NewSimpleClientset(
		&appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{Name: "rs", Namespace: "ns", UID: "rsuid", OwnerReferences: []metav1.OwnerReference{controllerOwner("Deployment", "deploy", "deployuid")}}},
		&batchv1.Job{ObjectMeta: metav1.ObjectMeta{Name: "job", Namespace: "ns", UID: "jobuid", OwnerReferences: []metav1.OwnerReference{controllerOwner("CronJob", "cron", "cronuid")}}},
	)
	clients := &k8s.CompanionClients{Typed: client}
	cases := []struct {
		name             string
		pod              *corev1.Pod
		category, action string
		allowed          bool
		owner            string
	}{
		{"standalone", &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod", Namespace: "ns", UID: "uid", ResourceVersion: "1"}}, "killable", "Kill", true, ""},
		{"noncontroller", &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod", Namespace: "ns", UID: "uid", OwnerReferences: []metav1.OwnerReference{{Kind: "Job", Name: "ignored", UID: "x"}}}}, "killable", "Kill", true, ""},
		{"replicaset", &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod", Namespace: "ns", UID: "uid", OwnerReferences: []metav1.OwnerReference{controllerOwner("ReplicaSet", "rs", "rsuid")}}}, "reschedulable", "Evict", true, "Deployment/deploy"},
		{"job", &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod", Namespace: "ns", UID: "uid", OwnerReferences: []metav1.OwnerReference{controllerOwner("Job", "job", "jobuid")}}}, "killable", "Kill", true, "CronJob/cron"},
		{"stateful", &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod", Namespace: "ns", UID: "uid", OwnerReferences: []metav1.OwnerReference{controllerOwner("StatefulSet", "set", "setuid")}}}, "reschedulable", "Evict", true, "StatefulSet/set"},
		{"daemon", &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod", Namespace: "ns", UID: "uid", OwnerReferences: []metav1.OwnerReference{controllerOwner("DaemonSet", "daemon", "duid")}}}, "daemon", "Evict", false, "DaemonSet/daemon"},
		{"node", &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod", Namespace: "ns", UID: "uid", OwnerReferences: []metav1.OwnerReference{controllerOwner("Node", "node", "nuid")}}}, "daemon", "Evict", false, "Node/node"},
		{"terminal", &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod", Namespace: "ns", UID: "uid"}, Status: corev1.PodStatus{Phase: corev1.PodSucceeded}}, "killable", "Kill", false, ""},
		{"deleting", &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod", Namespace: "ns", UID: "uid", DeletionTimestamp: &metav1.Time{Time: time.Now()}}}, "killable", "Kill", false, ""},
		{"mirror", &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod", Namespace: "ns", UID: "uid", Annotations: map[string]string{corev1.MirrorPodAnnotationKey: "x"}}}, "killable", "Kill", false, ""},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			preview, _, err := classifyEviction(context.Background(), clients, test.pod, "ctx")
			if err != nil {
				t.Fatal(err)
			}
			if preview.Category != test.category || preview.Action != test.action || preview.Allowed != test.allowed {
				t.Fatalf("preview=%+v", preview)
			}
			got := ""
			if preview.Owner != nil {
				got = preview.Owner.Kind + "/" + preview.Owner.Name
			}
			if got != test.owner {
				t.Fatalf("owner=%q want=%q", got, test.owner)
			}
			if !preview.Allowed && (preview.PreviewToken != "" || preview.ExpiresAt != "") {
				t.Fatal("denied preview has token")
			}
		})
	}
}

func TestClassifyEvictionOwnerFallbackAndCancellation(t *testing.T) {
	client := fake.NewSimpleClientset(
		&appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{Name: "forbidden", Namespace: "ns", UID: "uid-forbidden"}},
		&appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{Name: "replaced", Namespace: "ns", UID: "new-uid"}},
	)
	client.PrependReactor("get", "replicasets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		switch action.(k8stesting.GetAction).GetName() {
		case "forbidden":
			return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "replicasets"}, "forbidden", errors.New("sentinel"))
		case "cancelled":
			return true, nil, context.Canceled
		}
		return false, nil, nil
	})
	clients := &k8s.CompanionClients{Typed: client}
	for _, test := range []struct{ name, owner, uid string }{
		{"missing", "missing", "uid-missing"},
		{"forbidden", "forbidden", "uid-forbidden"},
		{"replaced UID", "replaced", "old-uid"},
	} {
		t.Run(test.name, func(t *testing.T) {
			preview, direct, err := classifyEviction(context.Background(), clients, &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod", Namespace: "ns", UID: "pod", OwnerReferences: []metav1.OwnerReference{controllerOwner("ReplicaSet", test.owner, test.uid)}}}, "ctx")
			if err != nil || !preview.Allowed || preview.Owner == nil || preview.Owner.Name != test.owner || direct == nil || direct.Name != test.owner {
				t.Fatalf("preview=%+v direct=%+v err=%v", preview, direct, err)
			}
		})
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	preview, direct, err := classifyEviction(ctx, clients, &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod", Namespace: "ns", UID: "pod", OwnerReferences: []metav1.OwnerReference{controllerOwner("ReplicaSet", "cancelled", "uid-cancelled")}}}, "ctx")
	if !errors.Is(err, context.Canceled) || direct != nil || preview != (EvictionPreview{}) {
		t.Fatalf("cancelled preview=%+v direct=%+v err=%v", preview, direct, err)
	}
}

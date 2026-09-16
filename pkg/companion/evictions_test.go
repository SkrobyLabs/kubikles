package companion

import (
	"context"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"
	"kubikles/pkg/k8s"
)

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

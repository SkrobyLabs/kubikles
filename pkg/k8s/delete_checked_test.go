package k8s

import (
	"context"
	"errors"
	"strings"
	"testing"

	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	policyv1 "k8s.io/api/policy/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
	clienttesting "k8s.io/client-go/testing"
)

// preconditionConflict is the error the API server returns when a UID
// precondition does not match (HTTP 409, reason Conflict).
func preconditionConflict(resource, name string) error {
	return apierrors.NewConflict(schema.GroupResource{Resource: resource}, name,
		errors.New("Precondition failed: UID in precondition: old-uid, UID in object meta: new-uid"))
}

func lastDeleteOptions(t *testing.T, actions []clienttesting.Action) metav1.DeleteOptions {
	t.Helper()
	for i := len(actions) - 1; i >= 0; i-- {
		if d, ok := actions[i].(clienttesting.DeleteAction); ok {
			return d.GetDeleteOptions()
		}
	}
	t.Fatalf("no delete action recorded: %v", actions)
	return metav1.DeleteOptions{}
}

func TestValidateCustomResourceGVR(t *testing.T) {
	cases := []struct {
		name, group, version, resource string
		ok                             bool
	}{
		{"valid", "example.com", "v1", "widgets", true},
		{"single-label group", "example", "v1beta1", "widgets", true},
		{"dot-dot group", "..", "api", "v1", false},
		{"dot group", ".", "v1", "widgets", false},
		{"empty group", "", "v1", "secrets", false},
		{"empty label", "example..com", "v1", "widgets", false},
		{"uppercase group", "Example.com", "v1", "widgets", false},
		{"slash in group", "example.com/x", "v1", "widgets", false},
		{"percent in group", "example%2Ecom", "v1", "widgets", false},
		{"dot-dot version", "example.com", "..", "widgets", false},
		{"uppercase version", "example.com", "V1", "widgets", false},
		{"empty version", "example.com", "", "widgets", false},
		{"dot-dot resource", "example.com", "v1", "..", false},
		{"slash in resource", "example.com", "v1", "widgets/status", false},
		{"percent in resource", "example.com", "v1", "%2e%2e", false},
		{"empty resource", "example.com", "v1", "", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateCustomResourceGVR(tc.group, tc.version, tc.resource)
			if (err == nil) != tc.ok {
				t.Fatalf("ValidateCustomResourceGVR(%q, %q, %q) = %v, want ok=%v", tc.group, tc.version, tc.resource, err, tc.ok)
			}
		})
	}
}

// The custom resource bindings take the coordinates from the caller. They
// must refuse bad coordinates before they build a client or a request.
func TestCustomResourceMethodsRefuseBadCoordinates(t *testing.T) {
	c := &Client{}
	calls := map[string]func() error{
		"ListCustomResourcesWithContext": func() error {
			_, err := c.ListCustomResourcesWithContext(context.Background(), "ctx", "..", "api", "v1", "")
			return err
		},
		"GetCustomResourceYaml": func() error {
			_, err := c.GetCustomResourceYaml("ctx", "..", "api", "v1", "", "secrets")
			return err
		},
		"UpdateCustomResourceYaml": func() error {
			return c.UpdateCustomResourceYaml("ctx", "..", "api", "v1", "", "secrets", "{}")
		},
		"DeleteCustomResource": func() error {
			return c.DeleteCustomResource("ctx", "..", "api", "v1", "", "secrets")
		},
		"DeleteCustomResourceChecked": func() error {
			return c.DeleteCustomResourceChecked("ctx", "..", "api", "v1", "", "secrets", "uid")
		},
		"WatchCRD": func() error {
			_, err := c.WatchCRD(context.Background(), "..", "api", "v1", "", "")
			return err
		},
	}
	for name, call := range calls {
		t.Run(name, func(t *testing.T) {
			if err := call(); err == nil || !strings.Contains(err.Error(), "invalid custom resource") {
				t.Fatalf("err = %v, want an invalid custom resource error", err)
			}
		})
	}
}

func TestDeleteObjectChecked_SendsUIDPrecondition(t *testing.T) {
	cs := fake.NewSimpleClientset(&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "web-0", Namespace: "ns", UID: "u1"}})
	if err := deleteChecked(context.Background(), cs, "Pod", "ns", "web-0", "u1", nil); err != nil {
		t.Fatal(err)
	}
	opts := lastDeleteOptions(t, cs.Actions())
	if opts.Preconditions == nil || opts.Preconditions.UID == nil || string(*opts.Preconditions.UID) != "u1" {
		t.Fatalf("expected uid precondition u1, got %+v", opts.Preconditions)
	}
}

func TestDeleteObjectChecked_NoUIDMeansNoPrecondition(t *testing.T) {
	for _, uid := range []string{"", "ns/web-0"} {
		cs := fake.NewSimpleClientset(&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "web-0", Namespace: "ns"}})
		if err := deleteChecked(context.Background(), cs, "Pod", "ns", "web-0", uid, nil); err != nil {
			t.Fatal(err)
		}
		if opts := lastDeleteOptions(t, cs.Actions()); opts.Preconditions != nil {
			t.Fatalf("uid %q: expected no precondition, got %+v", uid, opts.Preconditions)
		}
	}
}

func TestDeleteObjectChecked_MismatchIsReplacedError(t *testing.T) {
	cs := fake.NewSimpleClientset()
	cs.PrependReactor("delete", "pods", func(clienttesting.Action) (bool, runtime.Object, error) {
		return true, nil, preconditionConflict("pods", "web-0")
	})
	err := deleteChecked(context.Background(), cs, "Pod", "ns", "web-0", "old-uid", nil)
	if !isObjectReplaced(err) {
		t.Fatalf("expected ObjectReplacedError, got %v", err)
	}
	want := "Pod web-0 was replaced since it was selected; nothing was deleted"
	if err.Error() != want {
		t.Fatalf("message = %q, want %q", err.Error(), want)
	}
}

func TestDeleteObjectChecked_OtherConflictsPassThrough(t *testing.T) {
	cs := fake.NewSimpleClientset()
	cs.PrependReactor("delete", "pods", func(clienttesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewConflict(schema.GroupResource{Resource: "pods"}, "web-0", errors.New("the object has been modified"))
	})
	err := deleteChecked(context.Background(), cs, "Pod", "ns", "web-0", "old-uid", nil)
	if err == nil || isObjectReplaced(err) {
		t.Fatalf("expected the raw conflict, got %v", err)
	}
}

func TestDeleteObjectChecked_ConflictWithoutUIDIsNotReplaced(t *testing.T) {
	cs := fake.NewSimpleClientset()
	cs.PrependReactor("delete", "pods", func(clienttesting.Action) (bool, runtime.Object, error) {
		return true, nil, preconditionConflict("pods", "web-0")
	})
	if err := deleteChecked(context.Background(), cs, "Pod", "ns", "web-0", "", nil); isObjectReplaced(err) {
		t.Fatalf("no uid was sent, error must not be classified as replaced: %v", err)
	}
}

func TestDeleteObjectChecked_UnknownKind(t *testing.T) {
	err := deleteChecked(context.Background(), fake.NewSimpleClientset(), "Bogus", "ns", "x", "u", nil)
	if err == nil || !strings.Contains(err.Error(), "not supported") {
		t.Fatalf("expected unsupported kind error, got %v", err)
	}
}

func TestDeleteObjectChecked_EveryKindIssuesDelete(t *testing.T) {
	for _, kind := range checkedDeleteKinds() {
		cs := fake.NewSimpleClientset()
		// A missing object is fine: the fake records the delete either way.
		_ = deleteChecked(context.Background(), cs, kind, "ns", "x", "u1", nil)
		opts := lastDeleteOptions(t, cs.Actions())
		if opts.Preconditions == nil || opts.Preconditions.UID == nil || string(*opts.Preconditions.UID) != "u1" {
			t.Errorf("kind %s: expected uid precondition, got %+v", kind, opts.Preconditions)
		}
	}
}

func TestForceDeletePodChecked_ZeroGraceAndUID(t *testing.T) {
	cs := fake.NewSimpleClientset(&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "web-0", Namespace: "ns", UID: "u1"}})
	c := &Client{clientset: cs, currentContext: "ctx"}
	if err := c.ForceDeletePodChecked("", "ns", "web-0", "u1"); err != nil {
		t.Fatal(err)
	}
	opts := lastDeleteOptions(t, cs.Actions())
	if opts.GracePeriodSeconds == nil || *opts.GracePeriodSeconds != 0 {
		t.Fatalf("expected grace 0, got %v", opts.GracePeriodSeconds)
	}
	if opts.Preconditions == nil || string(*opts.Preconditions.UID) != "u1" {
		t.Fatalf("expected uid precondition, got %+v", opts.Preconditions)
	}
}

func evictionFrom(t *testing.T, actions []clienttesting.Action) *policyv1.Eviction {
	t.Helper()
	for _, a := range actions {
		if c, ok := a.(clienttesting.CreateAction); ok && c.GetSubresource() == "eviction" {
			return c.GetObject().(*policyv1.Eviction)
		}
	}
	t.Fatalf("no eviction recorded: %v", actions)
	return nil
}

func TestEvictPodChecked_SendsUIDPrecondition(t *testing.T) {
	cs := fake.NewSimpleClientset(&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "web-0", Namespace: "ns", UID: "u1"}})
	c := &Client{clientset: cs, currentContext: "ctx"}
	if err := c.EvictPodChecked("", "ns", "web-0", "u1"); err != nil {
		t.Fatal(err)
	}
	ev := evictionFrom(t, cs.Actions())
	if ev.DeleteOptions == nil || ev.DeleteOptions.Preconditions == nil || string(*ev.DeleteOptions.Preconditions.UID) != "u1" {
		t.Fatalf("expected uid precondition on the eviction, got %+v", ev.DeleteOptions)
	}
}

func TestEvictPodChecked_NoUIDLeavesDeleteOptionsNil(t *testing.T) {
	cs := fake.NewSimpleClientset(&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "web-0", Namespace: "ns"}})
	c := &Client{clientset: cs, currentContext: "ctx"}
	if err := c.EvictPodChecked("", "ns", "web-0", ""); err != nil {
		t.Fatal(err)
	}
	if ev := evictionFrom(t, cs.Actions()); ev.DeleteOptions != nil {
		t.Fatalf("expected nil DeleteOptions, got %+v", ev.DeleteOptions)
	}
}

func TestEvictPodChecked_MismatchIsReplacedError(t *testing.T) {
	cs := fake.NewSimpleClientset()
	cs.PrependReactor("create", "pods", func(a clienttesting.Action) (bool, runtime.Object, error) {
		if a.GetSubresource() != "eviction" {
			return false, nil, nil
		}
		return true, nil, preconditionConflict("pods", "web-0")
	})
	c := &Client{clientset: cs, currentContext: "ctx"}
	err := c.EvictPodChecked("", "ns", "web-0", "old-uid")
	if !isObjectReplaced(err) || !strings.Contains(err.Error(), "Pod web-0 was replaced since it was selected; nothing was deleted") {
		t.Fatalf("expected replaced error, got %v", err)
	}
}

func TestEvictPodChecked_PDBTooManyRequestsPassesThrough(t *testing.T) {
	cs := fake.NewSimpleClientset()
	cs.PrependReactor("create", "pods", func(a clienttesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewTooManyRequests("Cannot evict pod as it would violate the pod's disruption budget.", 10)
	})
	c := &Client{clientset: cs, currentContext: "ctx"}
	err := c.EvictPodChecked("", "ns", "web-0", "u1")
	if err == nil || isObjectReplaced(err) || !apierrors.IsTooManyRequests(err) {
		t.Fatalf("expected the PDB error unchanged, got %v", err)
	}
}

func TestDeleteDynamicChecked(t *testing.T) {
	gvr := schema.GroupVersionResource{Group: "example.io", Version: "v1", Resource: "widgets"}
	scheme := runtime.NewScheme()
	dc := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(scheme, map[schema.GroupVersionResource]string{gvr: "WidgetList"})

	if err := deleteDynamicChecked(context.Background(), dc, gvr, "widgets", "ns", "w1", "u1"); err == nil {
		// missing object: NotFound is expected, the action is what we check
		t.Log("delete of missing object succeeded")
	}
	opts := lastDeleteOptions(t, dc.Actions())
	if opts.Preconditions == nil || string(*opts.Preconditions.UID) != "u1" {
		t.Fatalf("expected uid precondition, got %+v", opts.Preconditions)
	}

	dc.PrependReactor("delete", "widgets", func(clienttesting.Action) (bool, runtime.Object, error) {
		return true, nil, preconditionConflict("widgets", "w1")
	})
	err := deleteDynamicChecked(context.Background(), dc, gvr, "widgets", "", "w1", "u1")
	if !isObjectReplaced(err) {
		t.Fatalf("expected replaced error, got %v", err)
	}
	if err := deleteDynamicChecked(context.Background(), dc, gvr, "widgets", "", "w1", ""); isObjectReplaced(err) {
		t.Fatalf("without uid the conflict must stay raw: %v", err)
	}
}

// Messages captured from a real API server (k3s playground) for a delete,
// eviction, force delete, custom resource delete and cluster-scoped delete
// whose UID precondition did not match. All are HTTP 409 Conflict.
func TestIsPreconditionConflict_RealServerMessages(t *testing.T) {
	const tail = " The object might have been deleted and then recreated"
	real := []struct{ resource, name, msg string }{
		{"pods", "pc-pod", `Operation cannot be fulfilled on Pod "pc-pod": the UID in the precondition (41ec4a39-c000-4a7b-a9ad-a0b8fe38f1b9) does not match the UID in record (742517e7-6344-4365-9468-e236aafb0e68).` + tail},
		{"gadgets.kx-play.test", "pc-gadget", `Operation cannot be fulfilled on Gadget.kx-play.test "pc-gadget": the UID in the precondition (71bbeafe-ecd7-48e6-a58e-8eb4d967ea39) does not match the UID in record (2c7ee97b-883a-49ca-b127-2007506bc38f).` + tail},
		{"clusterroles.rbac.authorization.k8s.io", "pc-clusterrole", `Operation cannot be fulfilled on ClusterRole.rbac.authorization.k8s.io "pc-clusterrole": the UID in the precondition (97a24f23-a563-4d8a-951a-b205d4cfc18b) does not match the UID in record (9b96fb4c-519c-4d20-9d76-71645f4750e2).` + tail},
	}
	for _, r := range real {
		conflict := &apierrors.StatusError{ErrStatus: metav1.Status{
			Status: metav1.StatusFailure, Code: 409, Reason: metav1.StatusReasonConflict, Message: r.msg,
		}}
		if !isPreconditionConflict(conflict) {
			t.Errorf("%s: real server message not recognized: %s", r.resource, r.msg)
		}
	}
	// A different conflict (optimistic locking) must not match.
	other := &apierrors.StatusError{ErrStatus: metav1.Status{
		Status: metav1.StatusFailure, Code: 409, Reason: metav1.StatusReasonConflict,
		Message: `Operation cannot be fulfilled on pods "x": the object has been modified; please apply your changes to the latest version and try again`,
	}}
	if isPreconditionConflict(other) {
		t.Error("an optimistic-locking conflict was classified as a precondition failure")
	}
}

func TestDeleteJobDeletesItsPods(t *testing.T) {
	for name, remove := range map[string]func(*Client) error{
		"by name":     func(c *Client) error { return c.DeleteJob("ctx", "ns", "job") },
		"checked":     func(c *Client) error { return c.DeleteObjectChecked("ctx", "Job", "ns", "job", "uid-1") },
		"without uid": func(c *Client) error { return c.DeleteObjectChecked("ctx", "Job", "ns", "job", "") },
	} {
		cs := fake.NewSimpleClientset(&batchv1.Job{ObjectMeta: metav1.ObjectMeta{Name: "job", Namespace: "ns", UID: "uid-1"}})
		if err := remove(&Client{clientset: cs, currentContext: "ctx"}); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		opts := lastDeleteOptions(t, cs.Actions())
		if opts.PropagationPolicy == nil || *opts.PropagationPolicy != metav1.DeletePropagationBackground {
			t.Errorf("%s: pods are orphaned: %+v", name, opts)
		}
		if name == "checked" && (opts.Preconditions == nil || *opts.Preconditions.UID != "uid-1") {
			t.Errorf("UID precondition lost: %+v", opts)
		}
	}
}

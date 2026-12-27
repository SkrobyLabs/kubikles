package k8s

import (
	"errors"
	"testing"

	authv1 "k8s.io/api/authorization/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	ktesting "k8s.io/client-go/testing"
)

func TestRBACReviewDecision(t *testing.T) {
	for _, tc := range []struct {
		status  authv1.SubjectAccessReviewStatus
		err     error
		unknown bool
	}{
		{authv1.SubjectAccessReviewStatus{}, errors.New("unavailable"), true},
		{authv1.SubjectAccessReviewStatus{EvaluationError: "webhook offline"}, nil, true},
		{authv1.SubjectAccessReviewStatus{Allowed: true}, nil, false},
		{authv1.SubjectAccessReviewStatus{Denied: true, Reason: "not permitted"}, nil, false},
	} {
		got := reviewDecision(tc.status, tc.err)
		if got.Indeterminate != tc.unknown || got.Allowed != tc.status.Allowed || got.Reason == "" {
			t.Errorf("bad review %#v", got)
		}
	}
}

func TestRBACResourceNamesAndSubresources(t *testing.T) {
	req := RBACCheckRequest{Resource: "pods/log", Verb: "get"}
	attrs := reviewAttributes(req)
	if attrs.Resource != "pods" || attrs.Subresource != "log" {
		t.Fatal("incorrect resource attributes")
	}
	rules := []rbacv1.PolicyRule{{Verbs: []string{"get"}, Resources: []string{"*/log"}, ResourceNames: []string{"sample"}}}
	if allowed, _ := roleGrantsAccess(rules, req); allowed {
		t.Fatal("expected named restriction")
	}
	req.ResourceName = "sample"
	if allowed, _ := roleGrantsAccess(rules, req); !allowed {
		t.Fatal("expected a match")
	}
}

func TestRBACGroupReviewUsesNamedSubject(t *testing.T) {
	cs := fake.NewSimpleClientset()
	cs.PrependReactor("create", "subjectaccessreviews", func(action ktesting.Action) (bool, runtime.Object, error) {
		spec := action.(ktesting.CreateAction).GetObject().(*authv1.SubjectAccessReview).Spec
		if spec.User != "" || len(spec.Groups) != 1 || spec.Groups[0] != "operators" || spec.ResourceAttributes.Namespace != "orders" {
			t.Fatalf("unexpected review %#v", spec)
		}
		return true, nil, errors.New("review unavailable")
	})
	client := &Client{clientset: cs}
	result, err := client.CheckRBACAccess(RBACCheckRequest{SubjectKind: "Group", SubjectName: "operators", Resource: "pods", Verb: "get", Namespace: "orders"})
	if err != nil || !result.Indeterminate || result.Allowed {
		t.Fatalf("review returned %#v, %v", result, err)
	}
}

package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	authv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
	kt "k8s.io/client-go/testing"
)

func TestBulkTargetsCoverEveryDeleter(t *testing.T) {
	target := BulkTarget{Context: "ctx", Action: "delete", Name: "demo", UID: "uid-1"}
	for kind := range deleters {
		target.Kind = kind
		target.Namespace = "default"
		if _, err := target.resource(); err == nil {
			continue
		}
		target.Namespace = ""
		if _, err := target.resource(); err != nil {
			t.Errorf("missing %s: %v", kind, err)
		}
	}
	target.Kind = "CustomResource"
	target.Group = "other.example.org"
	target.Version = "v1"
	target.Resource = "jobs"
	if g, err := target.resource(); err != nil || g.Group != target.Group {
		t.Fatalf("resolved built-in instead of custom: %v %v", g, err)
	}
	target.Kind = "Pod"
	target.Namespace = "default"
	target.Action = "evict"
	g, err := target.resource()
	if err != nil || target.access(g).Verb != "create" || target.access(g).Subresource != "eviction" {
		t.Fatal("wrong eviction access")
	}
	target.Action = "cordon"
	if _, err := target.resource(); err == nil {
		t.Error("allowed cordoning a pod")
	}
	target.UID = "default/demo"
	target.Action = "delete"
	if _, err := target.resource(); err == nil {
		t.Error("accepted a synthetic UID")
	}
}

func TestBulkRestartIncludesUID(t *testing.T) {
	cs := fake.NewSimpleClientset(&appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "api", Namespace: "shop", UID: "observed"}})
	target := BulkTarget{Context: "ctx", Kind: "Deployment", Name: "api", Namespace: "shop", UID: "observed", Action: "restart"}
	if err := patchBulkTarget(context.Background(), cs, target); err != nil {
		t.Fatal(err)
	}
	data := string(cs.Actions()[0].(kt.PatchAction).GetPatch())
	if !strings.Contains(data, `"uid":"observed"`) || !strings.Contains(data, "restartedAt") {
		t.Fatal(data)
	}
}

func TestBulkReviewChecksNamedAccessAndIdentity(t *testing.T) {
	for _, mode := range []string{"allow", "deny", "replaced"} {
		t.Run(mode, func(t *testing.T) {
			api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews":
					var review authv1.SelfSubjectAccessReview
					if err := json.NewDecoder(r.Body).Decode(&review); err != nil {
						t.Error(err)
					}
					a := review.Spec.ResourceAttributes
					if a == nil || a.Group != "apps" || a.Name != "api" || a.Namespace != "shop" || a.Resource != "deployments" || a.Verb != "patch" {
						t.Errorf("unexpected review %v", a)
					}
					fmt.Fprintf(w, `{"apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectAccessReview","status":{"allowed":%t}}`, mode != "deny")
				case "/apis/apps/v1/namespaces/shop/deployments/api":
					if mode == "deny" || r.Method != "GET" {
						t.Errorf("unexpected request %s", r.Method)
					}
					uid := "original"
					if mode == "replaced" {
						uid = "new"
					}
					fmt.Fprintf(w, `{"metadata":{"uid":"%s"}}`, uid)
				default:
					t.Errorf("unexpected URL %s", r.URL)
					w.WriteHeader(404)
				}
			}))
			defer api.Close()
			cs := kubernetes.NewForConfigOrDie(&rest.Config{Host: api.URL, ContentConfig: rest.ContentConfig{ContentType: "application/json"}})
			target := BulkTarget{Context: "ctx", Kind: "Deployment", Name: "api", Namespace: "shop", UID: "original", Action: "restart"}
			g, err := target.resource()
			if err != nil {
				t.Fatal(err)
			}
			note, err := checkBulkTarget(context.Background(), cs, g, target)
			if mode == "allow" && (err != nil || note != "") || mode == "deny" && (err == nil || !strings.Contains(err.Error(), "denied")) || mode == "replaced" && !isObjectReplaced(err) {
				t.Fatalf("%s: %q %v", mode, note, err)
			}
		})
	}
}

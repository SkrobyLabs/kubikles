package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"kubikles/pkg/k8s"
	"kubikles/pkg/rows"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

func TestReplacedObjectIsNotTheSelectedOne(t *testing.T) {
	pod := func(uid string) *corev1.Pod {
		return &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: "ns", Name: "web-0", UID: types.UID(uid)}}
	}
	cases := []struct {
		name string
		ref  rows.ObjectRef
		obj  *corev1.Pod
		want bool
	}{
		{"same object", rows.ObjectRef{Name: "web-0", UID: "aaa"}, pod("aaa"), false},
		{"recreated under the same name", rows.ObjectRef{Name: "web-0", UID: "aaa"}, pod("bbb"), true},
		{"lookup by name only", rows.ObjectRef{Name: "web-0"}, pod("bbb"), false},
		{"row id that is a namespace/name key, not a uid", rows.ObjectRef{Name: "web-0", UID: "ns/web-0"}, pod("bbb"), false},
		{"object without a uid", rows.ObjectRef{Name: "web-0", UID: "aaa"}, pod(""), false},
	}
	for _, c := range cases {
		if got := replacedObject(c.ref, c.obj); got != c.want {
			t.Errorf("%s: replacedObject = %v, want %v", c.name, got, c.want)
		}
	}
}

// newCRTestApp starts an API server that serves one widget with the given
// uid and returns an App whose current context points at it, plus the list
// of request paths the server saw.
func newCRTestApp(t *testing.T, uid string) (*App, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var paths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths = append(paths, r.URL.Path)
		mu.Unlock()
		if r.URL.Path != "/apis/example.com/v1/namespaces/ns/widgets/w" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"apiVersion":"example.com/v1","kind":"Widget","metadata":{"name":"w","namespace":"ns","uid":%q}}`, uid)
	}))
	t.Cleanup(srv.Close)

	home := t.TempDir()
	t.Setenv("HOME", home)
	config := clientcmdapi.NewConfig()
	config.CurrentContext = "test"
	config.Contexts["test"] = &clientcmdapi.Context{Cluster: "test-cluster", AuthInfo: "test-user"}
	config.Clusters["test-cluster"] = &clientcmdapi.Cluster{Server: srv.URL}
	config.AuthInfos["test-user"] = &clientcmdapi.AuthInfo{Token: "token"}
	path := filepath.Join(home, ".kube", "config")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := clientcmd.WriteToFile(*config, path); err != nil {
		t.Fatal(err)
	}
	client, err := k8s.NewClient()
	if err != nil {
		t.Fatal(err)
	}
	return &App{k8sClient: client}, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), paths...)
	}
}

func TestGetObjectReportsReplacedObject(t *testing.T) {
	a, _ := newCRTestApp(t, "bbbbbbbb-0000-4000-8000-000000000002")
	ref := rows.ObjectRef{Type: "crd:example.com/v1/widgets", Namespace: "ns", Name: "w", UID: "aaaaaaaa-0000-4000-8000-000000000001"}
	_, err := a.getObject(context.Background(), ref)
	if !errors.Is(err, rows.ErrObjectReplaced) {
		t.Fatalf("err = %v, want ErrObjectReplaced", err)
	}
	if !errors.Is(err, rows.ErrObjectNotFound) || !strings.Contains(err.Error(), "replaced") {
		t.Fatalf("err = %v, want a not-found error that says replaced", err)
	}

	ref.UID = "bbbbbbbb-0000-4000-8000-000000000002"
	if _, err := a.getObject(context.Background(), ref); err != nil {
		t.Fatalf("same uid: %v", err)
	}
	ref.Name = "missing"
	if _, err := a.getObject(context.Background(), ref); !errors.Is(err, rows.ErrObjectNotFound) || errors.Is(err, rows.ErrObjectReplaced) {
		t.Fatalf("missing object: err = %v, want ErrObjectNotFound only", err)
	}
}

// "crd:../api/v1" with the name "secrets" would read /api/v1/secrets through
// the dynamic client. getObject must refuse it before any request.
func TestGetObjectRefusesPathTraversal(t *testing.T) {
	a, paths := newCRTestApp(t, "bbbbbbbb-0000-4000-8000-000000000002")
	for _, typ := range []string{"crd:../api/v1", "crd:/v1/secrets", "crd:example.com/../secrets", "crd:example.com/v1/.."} {
		t.Run(typ, func(t *testing.T) {
			_, err := a.getObject(context.Background(), rows.ObjectRef{Type: typ, Name: "secrets"})
			if err == nil || !strings.Contains(err.Error(), "invalid custom resource") {
				t.Fatalf("err = %v, want an invalid custom resource error", err)
			}
		})
	}
	if got := paths(); len(got) != 0 {
		t.Fatalf("the API server got requests: %v", got)
	}
}

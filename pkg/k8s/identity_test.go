package k8s

import (
	"context"
	"sync"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

func TestSanitizeServerURL(t *testing.T) {
	cases := map[string]string{
		"https://k8s.example.com:6443/":                                 "https://k8s.example.com:6443",
		"https://admin:secret@k8s.example.com/k8s/clusters/c-1?token=x": "https://k8s.example.com/k8s/clusters/c-1",
		"https://k8s.example.com#frag":                                  "https://k8s.example.com",
		"unix:///var/run/socket":                                        "",
		"not a url":                                                     "",
		"":                                                              "",
	}
	for in, want := range cases {
		if got := SanitizeServerURL(in); got != want {
			t.Errorf("SanitizeServerURL(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestIdentityFromConfig(t *testing.T) {
	raw := clientcmdapi.Config{
		Contexts: map[string]*clientcmdapi.Context{
			"dev": {Cluster: "arn:aws:eks:eu-west-1:1:cluster/dev", AuthInfo: "me"},
		},
		Clusters: map[string]*clientcmdapi.Cluster{
			"arn:aws:eks:eu-west-1:1:cluster/dev": {Server: "https://user:pw@dev.example.com/?token=t"},
		},
	}
	id, ok := identityFromConfig(raw, "dev")
	if !ok {
		t.Fatal("context not found")
	}
	if id.Cluster != "arn:aws:eks:eu-west-1:1:cluster/dev" || id.Server != "https://dev.example.com" {
		t.Fatalf("unexpected identity %+v", id)
	}
	if _, ok := identityFromConfig(raw, "missing"); ok {
		t.Fatal("missing context reported as found")
	}
}

func TestKubeSystemUID(t *testing.T) {
	cs := fake.NewSimpleClientset(&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "kube-system", UID: "3f2c1d4e-5b6a-4c7d-8e9f-0a1b2c3d4e5f"}})
	if got := kubeSystemUID(context.Background(), cs); got != "3f2c1d4e-5b6a-4c7d-8e9f-0a1b2c3d4e5f" {
		t.Fatalf("uid = %q", got)
	}
	if got := kubeSystemUID(context.Background(), fake.NewSimpleClientset()); got != "" {
		t.Fatalf("uid without namespace = %q", got)
	}
}

func TestSilentAuth(t *testing.T) {
	raw := clientcmdapi.Config{
		Contexts: map[string]*clientcmdapi.Context{
			"token":    {Cluster: "c", AuthInfo: "token"},
			"exec":     {Cluster: "c", AuthInfo: "exec"},
			"provider": {Cluster: "c", AuthInfo: "provider"},
			"nouser":   {Cluster: "c", AuthInfo: "missing"},
		},
		AuthInfos: map[string]*clientcmdapi.AuthInfo{
			"token":    {Token: "x"},
			"exec":     {Exec: &clientcmdapi.ExecConfig{Command: "kubelogin"}},
			"provider": {AuthProvider: &clientcmdapi.AuthProviderConfig{Name: "oidc"}},
		},
	}
	for name, want := range map[string]bool{"token": true, "exec": false, "provider": false, "nouser": true, "absent": false} {
		if got := silentAuth(raw, name); got != want {
			t.Errorf("silentAuth(%q) = %v, want %v", name, got, want)
		}
	}
}

func TestSearchContexts(t *testing.T) {
	uids := map[string]string{"a": "uid-a", "b": "", "c": "UID-X", "d": "uid-x"}
	probe := func(_ context.Context, name string) string { return uids[name] }
	got := searchContexts(context.Background(), []string{"a", "b", "c"}, "uid-x", probe)
	if got != "c" {
		t.Fatalf("searchContexts = %q, want c (case-insensitive uid match)", got)
	}
	if got := searchContexts(context.Background(), []string{"a", "b"}, "uid-x", probe); got != "" {
		t.Fatalf("searchContexts without a match = %q, want empty", got)
	}

	// A cancelled search returns without probing.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	probed := 0
	var mu sync.Mutex
	counting := func(_ context.Context, name string) string {
		mu.Lock()
		probed++
		mu.Unlock()
		return uids[name]
	}
	if got := searchContexts(ctx, []string{"a", "d"}, "uid-x", counting); got != "" || probed != 0 {
		t.Fatalf("cancelled search = %q after %d probes, want empty after 0", got, probed)
	}
}

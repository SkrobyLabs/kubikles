package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// --- Digests and classification ---

func TestNormalizeServerURL(t *testing.T) {
	cases := []struct {
		name, in, want string
	}{
		{"plain https", "https://api.example.com", "https://api.example.com"},
		{"ipv6 with default port", "https://[2001:DB8::1]:443/", "https://[2001:db8::1]"},
		{"ipv6 with port", "https://[::1]:6443", "https://[::1]:6443"},
		{"ipv6 zone", "https://[fe80::1%25en0]:6443", "https://[fe80::1%25en0]:6443"},
		{"uppercase scheme and host", "HTTPS://API.Example.COM:6443", "https://api.example.com:6443"},
		{"https default port", "https://api.example.com:443", "https://api.example.com"},
		{"http default port", "http://api.example.com:80/", "http://api.example.com"},
		{"http keeps 443", "http://api.example.com:443", "http://api.example.com:443"},
		{"https keeps 80", "https://api.example.com:80", "https://api.example.com:80"},
		{"6443 kept", "https://api.example.com:6443", "https://api.example.com:6443"},
		{"user info removed", "https://admin:secret@api.example.com", "https://api.example.com"},
		{"query removed", "https://api.example.com/k8s/clusters/c-1?token=x", "https://api.example.com/k8s/clusters/c-1"},
		{"fragment removed", "https://api.example.com#frag", "https://api.example.com"},
		{"escaped slash kept", "https://api.example.com/a%2Fb/", "https://api.example.com/a%2Fb"},
		{"trailing slashes removed", "https://api.example.com/proxy///", "https://api.example.com/proxy"},
		{"trailing dot removed", "https://api.example.com.:6443/", "https://api.example.com:6443"},
		{"surrounding space", "  https://api.example.com  ", "https://api.example.com"},
		{"unix scheme", "unix:///var/run/socket", ""},
		{"ftp scheme", "ftp://api.example.com", ""},
		{"no scheme", "api.example.com:6443", ""},
		{"no host", "https://", ""},
		{"not a url", "not a url", ""},
		{"empty", "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := NormalizeServerURL(tc.in); got != tc.want {
				t.Fatalf("NormalizeServerURL(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}

func TestServerKey(t *testing.T) {
	// The golden value pins the digest format. Senders and receivers on
	// different versions must compute the same key.
	if got := ServerKey("https://api.example.com:6443"); got != "457ae2cb9fb08fede40fef59" {
		t.Fatalf("golden ServerKey = %q", got)
	}
	same := []string{
		"https://api.example.com:6443",
		"HTTPS://API.EXAMPLE.COM:6443/",
		"https://user:pw@api.example.com.:6443/?token=x#f",
	}
	for _, in := range same {
		t.Run(in, func(t *testing.T) {
			if got, want := ServerKey(in), ServerKey(same[0]); got != want {
				t.Fatalf("ServerKey(%q) = %q, want %q", in, got, want)
			}
		})
	}
	cases := []struct {
		name, in string
		empty    bool
	}{
		{"invalid url", "not a url", true},
		{"non-http scheme", "unix:///var/run/socket", true},
		{"empty", "", true},
		{"valid", "https://k8s.example.com", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ServerKey(tc.in)
			if tc.empty != (got == "") {
				t.Fatalf("ServerKey(%q) = %q, want empty=%v", tc.in, got, tc.empty)
			}
			if got != "" && len(got) != 24 {
				t.Fatalf("ServerKey(%q) has %d chars, want 24", tc.in, len(got))
			}
		})
	}
	if ServerKey("https://a.example.com") == ServerKey("https://b.example.com") {
		t.Fatal("different servers have the same key")
	}
	if ServerKey("https://a.example.com/x%2Fy") == ServerKey("https://a.example.com/x/y") {
		t.Fatal("escaped and plain slashes have the same key")
	}
}

func TestClusterKey(t *testing.T) {
	if got := ClusterKey("arn:aws:eks:eu-west-1:111122223333:cluster/prod"); got != "c50d98e137cda3a16740db96" {
		t.Fatalf("golden ClusterKey = %q", got)
	}
	if ClusterKey(" prod ") != ClusterKey("prod") {
		t.Fatal("ClusterKey does not trim spaces")
	}
	if ClusterKey("Prod") == ClusterKey("prod") {
		t.Fatal("ClusterKey ignores case")
	}
	if ClusterKey("") != "" || ClusterKey("   ") != "" {
		t.Fatal("ClusterKey of an empty name is not empty")
	}
	// The domain keeps a server key and a cluster key of the same text apart.
	if ClusterKey("https://a.example.com") == ServerKey("https://a.example.com") {
		t.Fatal("cluster and server digests share a domain")
	}
}

func TestServerClassification(t *testing.T) {
	cases := []struct {
		server         string
		loopback, weak bool
	}{
		{"https://localhost:6443", true, true},
		{"https://localhost.:6443", true, true},
		{"https://LOCALHOST", true, true},
		{"https://api.localhost", true, true},
		{"https://127.0.0.1:6443", true, true},
		{"https://127.10.20.30", true, true},
		{"https://[::1]:6443", true, true},
		{"https://[::ffff:127.0.0.1]:6443", true, true},
		{"https://0.0.0.0:6443", true, true},
		{"https://host.docker.internal:6443", true, true},
		{"https://kubernetes.docker.internal:6443", true, true},
		{"https://10.1.2.3:6443", false, true},
		{"https://172.16.0.1", false, true},
		{"https://172.31.255.255", false, true},
		{"https://172.32.0.1", false, false},
		{"https://192.168.1.10", false, true},
		{"https://100.64.0.1", false, true},
		{"https://100.127.255.255", false, true},
		{"https://100.128.0.1", false, false},
		{"https://169.254.10.20", false, true},
		{"https://[fe80::1]:6443", false, true},
		{"https://[fd00::1]:6443", false, true},
		{"https://kubernetes:6443", false, true},
		{"https://api.foo.internal", false, true},
		{"https://nas.local", false, true},
		{"https://k8s.lan", false, true},
		{"https://k8s.home.arpa", false, true},
		{"https://api.example.com", false, false},
		{"https://8.8.8.8", false, false},
		{"https://[2001:db8::1]", false, false},
		{"", false, true},
		{"unix:///var/run/socket", false, true},
	}
	for _, tc := range cases {
		t.Run(tc.server, func(t *testing.T) {
			host := serverHost(tc.server)
			if got := isLoopbackHost(host); got != tc.loopback {
				t.Errorf("loopback(%q) = %v, want %v", host, got, tc.loopback)
			}
			if got := isWeakHost(host); got != tc.weak {
				t.Errorf("weak(%q) = %v, want %v", host, got, tc.weak)
			}
		})
	}
}

func TestGenericClusterName(t *testing.T) {
	cases := map[string]bool{
		"kubernetes":         true,
		"Default":            true,
		"local":              true,
		"cluster":            true,
		"MINIKUBE":           true,
		"docker-desktop":     true,
		"docker-for-desktop": true,
		"rancher-desktop":    true,
		"orbstack":           true,
		"colima":             true,
		"microk8s-cluster":   true,
		"k3s-default":        true,
		"kind-dev":           true,
		"k3d-mycluster":      true,
		" minikube ":         true,
		"kind":               false,
		"k3d":                false,
		"prod-kubernetes":    false,
		"arn:aws:eks:eu-west-1:111122223333:cluster/prod": false,
		"": false,
	}
	for name, want := range cases {
		t.Run(name, func(t *testing.T) {
			if got := isGenericClusterName(name); got != want {
				t.Fatalf("isGenericClusterName(%q) = %v, want %v", name, got, want)
			}
		})
	}
}

func TestSilentAuth(t *testing.T) {
	raw := clientcmdapi.Config{
		Contexts: map[string]*clientcmdapi.Context{
			"token":    {Cluster: "c", AuthInfo: "token"},
			"cert":     {Cluster: "c", AuthInfo: "cert"},
			"exec":     {Cluster: "c", AuthInfo: "exec"},
			"provider": {Cluster: "c", AuthInfo: "provider"},
			"nouser":   {Cluster: "c", AuthInfo: "missing"},
			"nilctx":   nil,
		},
		AuthInfos: map[string]*clientcmdapi.AuthInfo{
			"token":    {Token: "x"},
			"cert":     {ClientCertificateData: []byte("c"), ClientKeyData: []byte("k")},
			"exec":     {Exec: &clientcmdapi.ExecConfig{Command: "kubelogin"}},
			"provider": {AuthProvider: &clientcmdapi.AuthProviderConfig{Name: "oidc"}},
		},
	}
	cases := []struct {
		context string
		want    bool
	}{
		{"token", true},
		{"cert", true},
		{"exec", false},
		{"provider", false},
		// The context names a user entry that does not exist. client-go then
		// sends no credentials and runs no plugin, so the login is silent.
		{"nouser", true},
		{"nilctx", false},
		{"absent", false},
	}
	for _, tc := range cases {
		t.Run(tc.context, func(t *testing.T) {
			if got := silentAuth(raw, tc.context); got != tc.want {
				t.Fatalf("silentAuth(%q) = %v, want %v", tc.context, got, tc.want)
			}
		})
	}
}

// --- UID reading and cache ---

const (
	testUID      = "3f2c1d4e-5b6a-4c7d-8e9f-0a1b2c3d4e5f"
	otherTestUID = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d"
)

func TestReadKubeSystemUID(t *testing.T) {
	cs := fake.NewSimpleClientset(&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "kube-system", UID: "3F2C1D4E-5B6A-4C7D-8E9F-0A1B2C3D4E5F"}})
	got, err := readKubeSystemUID(context.Background(), cs)
	if err != nil || got != testUID {
		t.Fatalf("uid = %q, %v; want lowercase %q", got, err, testUID)
	}
	if got, err := readKubeSystemUID(context.Background(), fake.NewSimpleClientset()); err == nil || got != "" {
		t.Fatalf("uid without namespace = %q, %v; want an error", got, err)
	}
	bad := fake.NewSimpleClientset(&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "kube-system", UID: "not-a-uuid"}})
	if got, err := readKubeSystemUID(context.Background(), bad); err == nil || got != "" {
		t.Fatalf("uid of a malformed namespace = %q, %v; want an error", got, err)
	}
}

func TestClusterUIDCache(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	var mu sync.Mutex
	clock := func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	}
	resetClusterUIDCache(clock)
	t.Cleanup(func() { resetClusterUIDCache(nil) })

	advance := func(d time.Duration) {
		mu.Lock()
		now = now.Add(d)
		mu.Unlock()
	}

	storeProbe("ok", testUID, UIDStatusOK)
	storeProbe("forbidden", "", UIDStatusForbidden)
	storeProbe("unreachable", "", UIDStatusUnreachable)
	storeProbe("skipped", "", UIDStatusSkipped)
	storeProbe("ok-without-uid", "", UIDStatusOK)

	cases := []struct {
		key, uid, status string
		ok               bool
	}{
		{"ok", testUID, UIDStatusOK, true},
		{"forbidden", "", UIDStatusForbidden, true},
		{"unreachable", "", UIDStatusUnreachable, true},
		{"skipped", "", "", false},
		{"ok-without-uid", "", "", false},
	}
	for _, tc := range cases {
		t.Run(tc.key, func(t *testing.T) {
			uid, status, ok := cachedProbe(tc.key)
			if uid != tc.uid || status != tc.status || ok != tc.ok {
				t.Fatalf("cachedProbe(%q) = %q, %q, %v; want %q, %q, %v", tc.key, uid, status, ok, tc.uid, tc.status, tc.ok)
			}
		})
	}

	advance(clusterUIDUnreachableTTL)
	if _, _, ok := cachedProbe("unreachable"); ok {
		t.Fatal("an unreachable result outlived its 30 second TTL")
	}
	if _, _, ok := cachedProbe("forbidden"); !ok {
		t.Fatal("a forbidden result expired with the unreachable TTL")
	}
	advance(clusterUIDCacheTTL - clusterUIDUnreachableTTL)
	if _, _, ok := cachedProbe("ok"); ok {
		t.Fatal("an ok result outlived its TTL")
	}
	if _, _, ok := cachedProbe("forbidden"); ok {
		t.Fatal("a forbidden result outlived its TTL")
	}
}

func TestUniqueClusterName(t *testing.T) {
	cases := map[string]bool{
		"arn:aws:eks:eu-west-1:111122223333:cluster/prod":         true,
		"arn:aws:eks:us-east-1:111122223333:cluster/my_cluster-2": true,
		"arn:aws-cn:eks:cn-north-1:111122223333:cluster/prod":     true,
		"arn:aws-us-gov:eks:us-gov-west-1:111122223333:cluster/c": true,
		"gke_my-project-123_us-central1-a_prod-cluster":           true,
		"gke_my-project_europe-west1_c1":                          true,
		"gke_example.com:my-project_us-east4_c1":                  true,
		"arn:aws:eks:eu-west-1:1:cluster/dev":                     false, // account is not 12 digits
		"arn:aws:iam::111122223333:role/admin":                    false,
		"arn:aws:eks:eu-west-1:111122223333:nodegroup/prod":       false,
		"arn:aws-xx:eks:eu-west-1:111122223333:cluster/prod":      false,
		"gke_proj_cluster":              false,
		"gke__us-central1_c1":           false,
		"gke_My-Project_us-central1_c1": false,
		"kind-dev":                      false,
		"minikube":                      false,
		"prod":                          false,
		"":                              false,
	}
	for name, want := range cases {
		t.Run(name, func(t *testing.T) {
			if got := isUniqueClusterName(name); got != want {
				t.Fatalf("isUniqueClusterName(%q) = %v, want %v", name, got, want)
			}
		})
	}
}

// --- searchContexts ---

func testLimits() linkLimits {
	return linkLimits{
		probeTimeout:  5 * time.Second,
		searchTimeout: 10 * time.Second,
		searchGrace:   2 * time.Second,
		searchLimit:   clusterSearchLimit,
		concurrency:   clusterSearchConcurrency,
	}
}

func TestSearchContextsPick(t *testing.T) {
	uids := map[string]string{"a": otherTestUID, "b": "", "c": strings.ToUpper(testUID), "d": testUID}
	probe := func(_ context.Context, name string) string { return uids[name] }
	cases := []struct {
		name      string
		names     []string
		preferred string
		want      string
		// matches is checked unless it is nil. A preferred match ends the
		// search at once, so the other matches depend on timing.
		matches []string
	}{
		{"first match by name, case-insensitive", []string{"d", "a", "b", "c"}, "", "c", []string{"c", "d"}},
		{"preferred match wins", []string{"a", "b", "c", "d"}, "d", "d", nil},
		{"preferred without match is ignored", []string{"a", "c", "d"}, "a", "c", []string{"c", "d"}},
		{"no match", []string{"a", "b"}, "", "", []string{}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			out := searchContexts(context.Background(), tc.names, testUID, tc.preferred, testLimits(), probe)
			if out.context != tc.want {
				t.Fatalf("context = %q, want %q", out.context, tc.want)
			}
			if tc.matches != nil && strings.Join(out.matches, ",") != strings.Join(tc.matches, ",") {
				t.Fatalf("matches = %q, want %q", out.matches, tc.matches)
			}
			if out.timedOut {
				t.Fatal("search reports a timeout")
			}
		})
	}
}

func TestSearchContextsEarlyReturnCancelsLeftovers(t *testing.T) {
	limits := testLimits()
	limits.searchGrace = 50 * time.Millisecond
	sawCancel := make(chan string, 2)
	probe := func(ctx context.Context, name string) string {
		if name == "a" {
			return testUID
		}
		<-ctx.Done()
		sawCancel <- name
		return ""
	}
	start := time.Now()
	out := searchContexts(context.Background(), []string{"a", "b", "c"}, testUID, "", limits, probe)
	if out.context != "a" {
		t.Fatalf("context = %q, want a", out.context)
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("search waited %v for blocked probes", elapsed)
	}
	if out.probed != 3 || out.notProbed != 0 {
		t.Fatalf("probed=%d notProbed=%d, want 3 and 0", out.probed, out.notProbed)
	}
	for i := 0; i < 2; i++ {
		select {
		case <-sawCancel:
		case <-time.After(3 * time.Second):
			t.Fatal("a leftover probe did not see the cancellation")
		}
	}
}

func TestSearchContextsConcurrencyLimit(t *testing.T) {
	var inFlight, maxInFlight atomic.Int32
	probe := func(context.Context, string) string {
		n := inFlight.Add(1)
		for {
			m := maxInFlight.Load()
			if n <= m || maxInFlight.CompareAndSwap(m, n) {
				break
			}
		}
		time.Sleep(50 * time.Millisecond)
		inFlight.Add(-1)
		return ""
	}
	names := make([]string, 30)
	for i := range names {
		names[i] = fmt.Sprintf("ctx-%02d", i)
	}
	out := searchContexts(context.Background(), names, testUID, "", testLimits(), probe)
	if got := maxInFlight.Load(); got > clusterSearchConcurrency {
		t.Fatalf("%d probes ran at once, limit %d", got, clusterSearchConcurrency)
	}
	if got := maxInFlight.Load(); got < 2 {
		t.Fatalf("probes did not run in parallel (max %d)", got)
	}
	if out.probed != len(names) || out.context != "" {
		t.Fatalf("outcome %+v, want all probed and no match", out)
	}
}

func TestSearchContextsPanickingProbe(t *testing.T) {
	probe := func(_ context.Context, name string) string {
		if name == "a" {
			panic("probe failure")
		}
		return testUID
	}
	out := searchContexts(context.Background(), []string{"a", "b"}, testUID, "", testLimits(), probe)
	if out.context != "b" || out.probed != 2 {
		t.Fatalf("outcome %+v, want b after 2 probes", out)
	}
}

func TestSearchContextsCanceledAndTimedOut(t *testing.T) {
	t.Run("canceled before start", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		var probed atomic.Int32
		probe := func(context.Context, string) string { probed.Add(1); return testUID }
		out := searchContexts(ctx, []string{"a", "b"}, testUID, "", testLimits(), probe)
		if out.context != "" || out.probed != 0 || out.notProbed != 2 || out.timedOut {
			t.Fatalf("outcome %+v, want nothing probed and no timeout", out)
		}
		time.Sleep(20 * time.Millisecond)
		if probed.Load() != 0 {
			t.Fatalf("%d probes ran after cancellation", probed.Load())
		}
	})
	t.Run("deadline", func(t *testing.T) {
		limits := testLimits()
		limits.concurrency = 1
		ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
		defer cancel()
		probe := func(ctx context.Context, _ string) string { <-ctx.Done(); return "" }
		out := searchContexts(ctx, []string{"a", "b", "c"}, testUID, "", limits, probe)
		if !out.timedOut || out.probed != 1 || out.notProbed != 2 {
			t.Fatalf("outcome %+v, want a timeout after 1 probe and 2 not probed", out)
		}
	})
}

// --- Kubeconfig-based tests ---

// fakeAPIServer is an API server that counts requests for kube-system and
// open connections. It uses TLS: client-go sends credentials and runs exec
// plugins only for TLS servers, so a plain HTTP server would hide a plugin
// that runs.
type fakeAPIServer struct {
	*httptest.Server
	hits  atomic.Int32
	conns atomic.Int32 // connections not closed yet
}

// waitNoConns waits until the server has no open connection.
func (s *fakeAPIServer) waitNoConns(t *testing.T) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for s.conns.Load() != 0 {
		if time.Now().After(deadline) {
			t.Fatalf("%d connections stay open after the probe", s.conns.Load())
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// newUIDServer serves the kube-system namespace with the given uid. An empty
// uid serves the namespace without a uid.
func newUIDServer(t *testing.T, uid string) *fakeAPIServer {
	return newFakeAPIServer(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"kind":"Namespace","apiVersion":"v1","metadata":{"name":"kube-system","uid":%q}}`, uid)
	})
}

func newFakeAPIServer(t *testing.T, handler http.HandlerFunc) *fakeAPIServer {
	t.Helper()
	s := &fakeAPIServer{}
	s.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/namespaces/kube-system" {
			http.NotFound(w, r)
			return
		}
		s.hits.Add(1)
		handler(w, r)
	}))
	s.Config.ConnState = func(_ net.Conn, state http.ConnState) {
		switch state {
		case http.StateNew:
			s.conns.Add(1)
		case http.StateClosed, http.StateHijacked:
			s.conns.Add(-1)
		}
	}
	s.StartTLS()
	t.Cleanup(s.Close)
	return s
}

// linkTestContext is one context of a test kubeconfig.
type linkTestContext struct {
	name    string
	cluster string // cluster entry name; default name + "-cluster"; "-" for none
	server  string
	exec    string // when set, the user runs an exec plugin that creates this file
	oidc    bool   // the user has an auth-provider plugin
}

// writeLinkKubeconfig writes ~/.kube/config in a temporary HOME.
func writeLinkKubeconfig(t *testing.T, current string, contexts ...linkTestContext) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	config := clientcmdapi.NewConfig()
	config.CurrentContext = current
	for _, c := range contexts {
		cluster := c.cluster
		switch cluster {
		case "":
			cluster = c.name + "-cluster"
		case "-":
			cluster = ""
		}
		user := c.name + "-user"
		config.Contexts[c.name] = &clientcmdapi.Context{Cluster: cluster, AuthInfo: user}
		if cluster != "" {
			config.Clusters[cluster] = &clientcmdapi.Cluster{Server: c.server, InsecureSkipTLSVerify: true}
		}
		auth := &clientcmdapi.AuthInfo{Token: "token-" + c.name}
		switch {
		case c.exec != "":
			auth = &clientcmdapi.AuthInfo{Exec: &clientcmdapi.ExecConfig{
				APIVersion:      "client.authentication.k8s.io/v1",
				Command:         "/bin/sh",
				Args:            []string{"-c", fmt.Sprintf(`touch %q; echo '{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","status":{"token":"exec-token"}}'`, c.exec)},
				InteractiveMode: clientcmdapi.NeverExecInteractiveMode,
			}}
		case c.oidc:
			auth = &clientcmdapi.AuthInfo{AuthProvider: &clientcmdapi.AuthProviderConfig{Name: "oidc"}}
		}
		config.AuthInfos[user] = auth
	}
	path := filepath.Join(home, ".kube", "config")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("create kubeconfig directory: %v", err)
	}
	if err := clientcmd.WriteToFile(*config, path); err != nil {
		t.Fatalf("write kubeconfig: %v", err)
	}
}

func newLinkTestClient(t *testing.T) *Client {
	t.Helper()
	resetClusterUIDCache(nil)
	t.Cleanup(func() { resetClusterUIDCache(nil) })
	client, err := NewClient()
	if err != nil {
		t.Fatalf("create client: %v", err)
	}
	t.Cleanup(client.CancelLinkProbes)
	return client
}

func withLinkLimits(t *testing.T, mutate func(*linkLimits)) {
	t.Helper()
	l := currentLinkLimits()
	mutate(&l)
	old := setLinkLimits(l)
	t.Cleanup(func() { setLinkLimits(old) })
}

func assertNoFile(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Stat(path); err == nil {
		t.Fatalf("exec plugin ran: %s exists", path)
	}
}

func TestLinkContexts(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "exec-ran")
	writeLinkKubeconfig(t, "b-public",
		linkTestContext{name: "b-public", cluster: "arn:aws:eks:eu-west-1:111122223333:cluster/prod", server: "HTTPS://API.Example.COM:443/"},
		linkTestContext{name: "a-kind", cluster: "kind-dev", server: "https://127.0.0.1:41234"},
		linkTestContext{name: "c-exec", cluster: "corp", server: "https://10.0.0.5:6443", exec: marker},
		linkTestContext{name: "d-nocluster", cluster: "-"},
	)
	client := newLinkTestClient(t)
	got, err := client.LinkContexts()
	if err != nil {
		t.Fatalf("LinkContexts: %v", err)
	}
	want := []LinkContext{
		{Name: "a-kind", ServerKey: ServerKey("https://127.0.0.1:41234"), ClusterKey: ClusterKey("kind-dev"), Loopback: true, WeakServer: true, GenericCluster: true, SilentAuth: true},
		{Name: "b-public", ServerKey: ServerKey("https://api.example.com"), ClusterKey: ClusterKey("arn:aws:eks:eu-west-1:111122223333:cluster/prod"), UniqueCluster: true, SilentAuth: true, Current: true},
		{Name: "c-exec", ServerKey: ServerKey("https://10.0.0.5:6443"), ClusterKey: ClusterKey("corp"), WeakServer: true},
		{Name: "d-nocluster", WeakServer: true, SilentAuth: true},
	}
	if len(got) != len(want) {
		t.Fatalf("got %d contexts, want %d: %+v", len(got), len(want), got)
	}
	for i := range want {
		t.Run(want[i].Name, func(t *testing.T) {
			if got[i] != want[i] {
				t.Fatalf("got %+v\nwant %+v", got[i], want[i])
			}
		})
	}
	data, err := json.Marshal(got)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	for _, secret := range []string{"example", "127.0.0.1", "10.0.0.5", "arn:aws", "kind-dev", "corp"} {
		if strings.Contains(strings.ToLower(string(data)), strings.ToLower(secret)) {
			t.Fatalf("LinkContexts JSON contains %q: %s", secret, data)
		}
	}
	assertNoFile(t, marker)
}

func TestLinkIdentity(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "exec-ran")
	current := newUIDServer(t, testUID)
	token := newUIDServer(t, testUID)
	execSrv := newUIDServer(t, testUID)
	forbidden := newFakeAPIServer(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_, _ = fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403}`)
	})
	closed := httptest.NewTLSServer(http.NotFoundHandler())
	closedURL := closed.URL
	closed.Close()
	writeLinkKubeconfig(t, "current",
		linkTestContext{name: "current", server: current.URL},
		linkTestContext{name: "token", server: token.URL},
		linkTestContext{name: "exec", server: execSrv.URL, exec: marker},
		linkTestContext{name: "forbidden", server: forbidden.URL},
		linkTestContext{name: "unreachable", server: closedURL},
	)
	resetClusterUIDCache(nil)
	t.Cleanup(func() { resetClusterUIDCache(nil) })
	// The active clientset is a fake: the current context must use it and
	// must not contact its server.
	activeCS := fake.NewSimpleClientset(&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "kube-system", UID: otherTestUID}})
	client := NewClientWithClientset(activeCS, "current")

	t.Run("empty name", func(t *testing.T) {
		if _, err := client.LinkIdentity(""); err == nil || !strings.Contains(err.Error(), "no context is selected") {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("unknown context", func(t *testing.T) {
		if _, err := client.LinkIdentity("missing"); err == nil || !strings.Contains(err.Error(), "missing") {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("current uses the active clientset", func(t *testing.T) {
		id, err := client.LinkIdentity("current")
		if err != nil {
			t.Fatalf("LinkIdentity: %v", err)
		}
		want := LinkIdentity{Context: "current", ServerKey: ServerKey(current.URL), ClusterKey: ClusterKey("current-cluster"), UID: otherTestUID, UIDStatus: UIDStatusOK}
		if id != want {
			t.Fatalf("got %+v, want %+v", id, want)
		}
		if current.hits.Load() != 0 {
			t.Fatalf("current server got %d requests, want 0", current.hits.Load())
		}
	})
	t.Run("silent context is probed", func(t *testing.T) {
		id, err := client.LinkIdentity("token")
		if err != nil || id.UID != testUID || id.UIDStatus != UIDStatusOK {
			t.Fatalf("got %+v, %v", id, err)
		}
		token.waitNoConns(t)
	})
	t.Run("exec context is skipped", func(t *testing.T) {
		id, err := client.LinkIdentity("exec")
		if err != nil || id.UID != "" || id.UIDStatus != UIDStatusSkipped {
			t.Fatalf("got %+v, %v", id, err)
		}
		if id.ServerKey != ServerKey(execSrv.URL) {
			t.Fatalf("server key = %q", id.ServerKey)
		}
		if execSrv.hits.Load() != 0 {
			t.Fatalf("exec server got %d requests", execSrv.hits.Load())
		}
		assertNoFile(t, marker)
	})
	t.Run("forbidden is cached", func(t *testing.T) {
		for i := 0; i < 2; i++ {
			id, err := client.LinkIdentity("forbidden")
			if err != nil || id.UID != "" || id.UIDStatus != UIDStatusForbidden {
				t.Fatalf("call %d: got %+v, %v", i, id, err)
			}
		}
		if forbidden.hits.Load() != 1 {
			t.Fatalf("forbidden server got %d requests, want 1", forbidden.hits.Load())
		}
		forbidden.waitNoConns(t)
	})
	t.Run("unreachable", func(t *testing.T) {
		id, err := client.LinkIdentity("unreachable")
		if err != nil || id.UID != "" || id.UIDStatus != UIDStatusUnreachable {
			t.Fatalf("got %+v, %v", id, err)
		}
	})
	t.Run("json shape", func(t *testing.T) {
		data, _ := json.Marshal(LinkIdentity{})
		if string(data) != `{"context":"","serverKey":"","clusterKey":"","uid":"","uidStatus":""}` {
			t.Fatalf("json = %s", data)
		}
	})
}

func TestProbeClusterUID(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "exec-ran")
	allowedMarker := filepath.Join(t.TempDir(), "exec-allowed-ran")
	token := newUIDServer(t, testUID)
	noUID := newUIDServer(t, "")
	execSrv := newUIDServer(t, testUID)
	execAllowed := newUIDServer(t, otherTestUID)
	// The current context is not probed here: the probes build their own
	// clients, which must leave no connection open.
	writeLinkKubeconfig(t, "current",
		linkTestContext{name: "current", server: "https://api.example.invalid"},
		linkTestContext{name: "token", server: token.URL},
		linkTestContext{name: "nouid", server: noUID.URL},
		linkTestContext{name: "exec", server: execSrv.URL, exec: marker},
		linkTestContext{name: "exec-allowed", server: execAllowed.URL, exec: allowedMarker},
	)
	client := newLinkTestClient(t)

	t.Run("exec without permission makes no call", func(t *testing.T) {
		uid, err := client.ProbeClusterUID("exec", false)
		if err != nil || uid != "" {
			t.Fatalf("got %q, %v", uid, err)
		}
		if execSrv.hits.Load() != 0 {
			t.Fatalf("exec server got %d requests", execSrv.hits.Load())
		}
		assertNoFile(t, marker)
	})
	t.Run("exec with permission runs the plugin", func(t *testing.T) {
		uid, err := client.ProbeClusterUID("exec-allowed", true)
		if err != nil || uid != otherTestUID {
			t.Fatalf("got %q, %v", uid, err)
		}
		if _, err := os.Stat(allowedMarker); err != nil {
			t.Fatalf("exec plugin did not run: %v", err)
		}
	})
	t.Run("unknown context", func(t *testing.T) {
		if _, err := client.ProbeClusterUID("missing", true); err == nil {
			t.Fatal("no error for an unknown context")
		}
	})
	t.Run("cache hit makes no second call", func(t *testing.T) {
		for i := 0; i < 2; i++ {
			uid, err := client.ProbeClusterUID("token", false)
			if err != nil || uid != testUID {
				t.Fatalf("probe %d: got %q, %v", i, uid, err)
			}
		}
		if token.hits.Load() != 1 {
			t.Fatalf("token server got %d requests, want 1", token.hits.Load())
		}
	})
	t.Run("probe closes its connections", func(t *testing.T) {
		if uid, err := client.ProbeClusterUID("token", false); err != nil || uid != testUID {
			t.Fatalf("got %q, %v", uid, err)
		}
		token.waitNoConns(t)
		execAllowed.waitNoConns(t)
	})
	t.Run("unreachable result is cached for 30 seconds", func(t *testing.T) {
		now := time.Now()
		var mu sync.Mutex
		resetClusterUIDCache(func() time.Time {
			mu.Lock()
			defer mu.Unlock()
			return now
		})
		for i := 0; i < 2; i++ {
			uid, err := client.ProbeClusterUID("nouid", false)
			if err != nil || uid != "" {
				t.Fatalf("probe %d: got %q, %v", i, uid, err)
			}
		}
		if noUID.hits.Load() != 1 {
			t.Fatalf("server got %d requests, want 1", noUID.hits.Load())
		}
		mu.Lock()
		now = now.Add(clusterUIDUnreachableTTL)
		mu.Unlock()
		if _, err := client.ProbeClusterUID("nouid", false); err != nil {
			t.Fatalf("probe: %v", err)
		}
		if noUID.hits.Load() != 2 {
			t.Fatalf("server got %d requests after the TTL, want 2", noUID.hits.Load())
		}
	})
}

func TestFindContextByClusterUID(t *testing.T) {
	t.Run("exec contexts are never contacted and skip is honoured", func(t *testing.T) {
		marker := filepath.Join(t.TempDir(), "exec-ran")
		execSrv := newUIDServer(t, testUID)
		oidcSrv := newUIDServer(t, testUID)
		alpha := newUIDServer(t, testUID)
		bravo := newUIDServer(t, testUID)
		other := newUIDServer(t, otherTestUID)
		writeLinkKubeconfig(t, "other",
			linkTestContext{name: "aa-exec", server: execSrv.URL, exec: marker},
			linkTestContext{name: "ab-oidc", server: oidcSrv.URL, oidc: true},
			linkTestContext{name: "alpha", server: alpha.URL},
			linkTestContext{name: "bravo", server: bravo.URL},
			linkTestContext{name: "other", server: other.URL},
		)
		client := newLinkTestClient(t)
		res, err := client.FindContextByClusterUID(strings.ToUpper(testUID), []string{"alpha"})
		if err != nil {
			t.Fatalf("FindContextByClusterUID: %v", err)
		}
		want := ClusterSearchResult{Context: "bravo", Matches: []string{"bravo"}, Probed: 2, SkippedInteractive: 2}
		if !reflect.DeepEqual(res, want) {
			t.Fatalf("got %+v, want %+v", res, want)
		}
		if execSrv.hits.Load() != 0 || oidcSrv.hits.Load() != 0 || alpha.hits.Load() != 0 {
			t.Fatalf("hits exec=%d oidc=%d alpha=%d, want 0", execSrv.hits.Load(), oidcSrv.hits.Load(), alpha.hits.Load())
		}
		assertNoFile(t, marker)
	})

	t.Run("pick prefers the current context", func(t *testing.T) {
		srv := newUIDServer(t, testUID)
		writeLinkKubeconfig(t, "charlie",
			linkTestContext{name: "alpha", server: srv.URL},
			linkTestContext{name: "bravo", server: srv.URL},
			linkTestContext{name: "charlie", server: srv.URL},
		)
		client := newLinkTestClient(t)
		res, err := client.FindContextByClusterUID(testUID, nil)
		if err != nil || res.Context != "charlie" {
			t.Fatalf("got %+v, %v; want charlie", res, err)
		}
	})

	t.Run("pick falls back to the first name", func(t *testing.T) {
		srv := newUIDServer(t, testUID)
		zulu := newUIDServer(t, otherTestUID)
		writeLinkKubeconfig(t, "zulu",
			linkTestContext{name: "charlie", server: srv.URL},
			linkTestContext{name: "bravo", server: srv.URL},
			linkTestContext{name: "delta", server: srv.URL},
			linkTestContext{name: "zulu", server: zulu.URL},
		)
		client := newLinkTestClient(t)
		res, err := client.FindContextByClusterUID(testUID, nil)
		if err != nil || res.Context != "bravo" {
			t.Fatalf("got %+v, %v; want bravo", res, err)
		}
	})

	t.Run("limit is counted in NotProbed", func(t *testing.T) {
		srv := newUIDServer(t, otherTestUID)
		// The current context uses the active clientset, which keeps its
		// connections, so it is outside the probed set here.
		contexts := []linkTestContext{{name: "home", server: "https://api.example.invalid"}}
		for i := 0; i < clusterSearchLimit+3; i++ {
			contexts = append(contexts, linkTestContext{name: fmt.Sprintf("ctx-%02d", i), server: srv.URL})
		}
		writeLinkKubeconfig(t, "home", contexts...)
		client := newLinkTestClient(t)
		res, err := client.FindContextByClusterUID(testUID, []string{"home"})
		if err != nil {
			t.Fatalf("FindContextByClusterUID: %v", err)
		}
		want := ClusterSearchResult{Matches: []string{}, Probed: clusterSearchLimit, NotProbed: 3}
		if !reflect.DeepEqual(res, want) {
			t.Fatalf("got %+v, want %+v", res, want)
		}
		if got := srv.hits.Load(); got != clusterSearchLimit {
			t.Fatalf("server got %d requests, want %d", got, clusterSearchLimit)
		}
		srv.waitNoConns(t)
	})

	t.Run("search uses the cache", func(t *testing.T) {
		srv := newUIDServer(t, testUID)
		writeLinkKubeconfig(t, "alpha", linkTestContext{name: "alpha", server: srv.URL})
		client := newLinkTestClient(t)
		if uid, err := client.ProbeClusterUID("alpha", false); err != nil || uid != testUID {
			t.Fatalf("probe: %q, %v", uid, err)
		}
		res, err := client.FindContextByClusterUID(testUID, nil)
		if err != nil || res.Context != "alpha" {
			t.Fatalf("got %+v, %v", res, err)
		}
		if srv.hits.Load() != 1 {
			t.Fatalf("server got %d requests, want 1", srv.hits.Load())
		}
	})

	t.Run("invalid uid", func(t *testing.T) {
		writeLinkKubeconfig(t, "alpha", linkTestContext{name: "alpha", server: "https://api.example.invalid"})
		client := newLinkTestClient(t)
		if _, err := client.FindContextByClusterUID("not-a-uid", nil); err == nil {
			t.Fatal("no error for an invalid uid")
		}
		if res, err := client.FindContextByClusterUID("  ", nil); err != nil || res.Context != "" || res.Probed != 0 || res.Matches == nil || len(res.Matches) != 0 {
			t.Fatalf("empty uid: %+v, %v", res, err)
		}
	})

	t.Run("time budget", func(t *testing.T) {
		release := make(chan struct{})
		slow := newFakeAPIServer(t, func(w http.ResponseWriter, r *http.Request) {
			select {
			case <-r.Context().Done():
			case <-release:
			}
		})
		t.Cleanup(func() { close(release) })
		writeLinkKubeconfig(t, "a", linkTestContext{name: "a", server: slow.URL}, linkTestContext{name: "b", server: slow.URL})
		client := newLinkTestClient(t)
		withLinkLimits(t, func(l *linkLimits) {
			l.concurrency = 1
			l.searchTimeout = 200 * time.Millisecond
		})
		res, err := client.FindContextByClusterUID(testUID, nil)
		if err != nil {
			t.Fatalf("FindContextByClusterUID: %v", err)
		}
		if !res.TimedOut || res.Probed != 1 || res.NotProbed != 1 || res.Context != "" {
			t.Fatalf("got %+v, want a timeout after 1 probe", res)
		}
	})
}

// blockingServer blocks every kube-system request until the client gives up.
func blockingServer(t *testing.T) (*fakeAPIServer, chan struct{}) {
	t.Helper()
	release := make(chan struct{})
	started := make(chan struct{}, 64)
	srv := newFakeAPIServer(t, func(w http.ResponseWriter, r *http.Request) {
		select {
		case started <- struct{}{}:
		default:
		}
		select {
		case <-r.Context().Done():
		case <-release:
		}
	})
	// Cleanups run last first: release the handlers before the server closes.
	t.Cleanup(func() { close(release) })
	return srv, started
}

type searchReply struct {
	res ClusterSearchResult
	err error
}

func startSearch(client *Client) chan searchReply {
	reply := make(chan searchReply, 1)
	go func() {
		res, err := client.FindContextByClusterUID(testUID, nil)
		reply <- searchReply{res, err}
	}()
	return reply
}

func waitStarted(t *testing.T, started chan struct{}) {
	t.Helper()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("the probe did not reach the server")
	}
}

func waitReply(t *testing.T, reply chan searchReply) searchReply {
	t.Helper()
	select {
	case r := <-reply:
		return r
	case <-time.After(5 * time.Second):
		t.Fatal("the search did not stop")
		return searchReply{}
	}
}

func TestCancelLinkProbesStopsSearch(t *testing.T) {
	srv, started := blockingServer(t)
	writeLinkKubeconfig(t, "a", linkTestContext{name: "a", server: srv.URL})
	client := newLinkTestClient(t)

	reply := startSearch(client)
	waitStarted(t, started)
	client.CancelLinkProbes()
	r := waitReply(t, reply)
	if !errors.Is(r.err, ErrLinkProbeCanceled) {
		t.Fatalf("err = %v, want ErrLinkProbeCanceled", r.err)
	}

	// Probes work again after a cancellation.
	if _, err := client.ProbeClusterUID("missing", false); err == nil {
		t.Fatal("no error for an unknown context")
	}
}

func TestNewSearchCancelsPrevious(t *testing.T) {
	srv, started := blockingServer(t)
	writeLinkKubeconfig(t, "a", linkTestContext{name: "a", server: srv.URL})
	client := newLinkTestClient(t)

	first := startSearch(client)
	waitStarted(t, started)
	second := startSearch(client)
	if r := waitReply(t, first); !errors.Is(r.err, ErrLinkProbeCanceled) {
		t.Fatalf("first search err = %v, want ErrLinkProbeCanceled", r.err)
	}
	waitStarted(t, started)
	client.CancelLinkProbes()
	if r := waitReply(t, second); !errors.Is(r.err, ErrLinkProbeCanceled) {
		t.Fatalf("second search err = %v, want ErrLinkProbeCanceled", r.err)
	}
}

func TestCancelLinkProbesStopsProbe(t *testing.T) {
	srv, started := blockingServer(t)
	writeLinkKubeconfig(t, "current", linkTestContext{name: "current", server: "https://api.example.invalid"}, linkTestContext{name: "a", server: srv.URL})
	client := newLinkTestClient(t)

	reply := make(chan string, 1)
	go func() {
		uid, _ := client.ProbeClusterUID("a", false)
		reply <- uid
	}()
	waitStarted(t, started)
	client.CancelLinkProbes()
	select {
	case uid := <-reply:
		if uid != "" {
			t.Fatalf("uid = %q after cancellation", uid)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("the probe did not stop")
	}

	// A canceled probe says nothing about the cluster: it is not cached, so
	// the next probe asks the server again.
	reply2 := make(chan string, 1)
	go func() {
		uid, _ := client.ProbeClusterUID("a", false)
		reply2 <- uid
	}()
	waitStarted(t, started)
	if got := srv.hits.Load(); got != 2 {
		t.Fatalf("server got %d requests, want 2", got)
	}
	client.CancelLinkProbes()
	select {
	case <-reply2:
	case <-time.After(3 * time.Second):
		t.Fatal("the second probe did not stop")
	}
}

// The current context is logged in already, through its plugin if it has
// one. Probes and searches use its active clientset and never skip it.
func TestCurrentExecContextIsProbedThroughActiveClientset(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "exec-ran")
	srv := newUIDServer(t, otherTestUID)
	writeLinkKubeconfig(t, "corp",
		linkTestContext{name: "corp", server: srv.URL, exec: marker},
	)
	resetClusterUIDCache(nil)
	t.Cleanup(func() { resetClusterUIDCache(nil) })
	activeCS := fake.NewSimpleClientset(&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "kube-system", UID: testUID}})
	client := NewClientWithClientset(activeCS, "corp")
	t.Cleanup(client.CancelLinkProbes)

	if uid, err := client.ProbeClusterUID("corp", false); err != nil || uid != testUID {
		t.Fatalf("probe of the current exec context: %q, %v", uid, err)
	}
	resetClusterUIDCache(nil)
	res, err := client.FindContextByClusterUID(testUID, nil)
	if err != nil {
		t.Fatalf("FindContextByClusterUID: %v", err)
	}
	if res.Context != "corp" || res.SkippedInteractive != 0 {
		t.Fatalf("got %+v, want corp and no skipped context", res)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("the exec plugin ran")
	}
	if srv.hits.Load() != 0 {
		t.Fatalf("server got %d requests, want 0", srv.hits.Load())
	}
}

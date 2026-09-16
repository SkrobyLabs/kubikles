package k8s

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

func TestNewCompanionClientsRequiresExactNonDebugContext(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	path := filepath.Join(home, ".kube", "config")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	config := clientcmdapi.NewConfig()
	config.CurrentContext = "desktop"
	for _, name := range []string{"desktop", "phone"} {
		config.Contexts[name] = &clientcmdapi.Context{Cluster: name, AuthInfo: name}
		config.Clusters[name] = &clientcmdapi.Cluster{Server: "https://" + name + ".invalid"}
		config.AuthInfos[name] = &clientcmdapi.AuthInfo{Token: name + "-token"}
	}
	if err := clientcmd.WriteToFile(*config, path); err != nil {
		t.Fatal(err)
	}
	client, err := NewClient()
	if err != nil {
		t.Fatal(err)
	}
	before := client.GetCurrentContext()
	clients, err := client.NewCompanionClients(context.Background(), "phone")
	if err != nil || clients.Context != "phone" || clients.Typed == nil || clients.Dynamic == nil || clients.Discovery == nil {
		t.Fatalf("create phone clients: %#v, %v", clients, err)
	}
	if client.GetCurrentContext() != before {
		t.Fatalf("companion client changed desktop context from %q to %q", before, client.GetCurrentContext())
	}
	for _, name := range []string{"", "missing", DebugClusterContextName} {
		_, err := client.NewCompanionClients(context.Background(), name)
		if err == nil || (name == "" && !errors.Is(err, ErrCompanionContext)) {
			t.Fatalf("context %q error = %v", name, err)
		}
	}
}

func TestCompanionReadScopeRejectsInvalidNamespaceBeforeClientUse(t *testing.T) {
	ctx := context.Background()
	cluster := CompanionKind{Namespaced: false}
	namespaced := CompanionKind{Namespaced: true}
	if _, err := ListCompanionResources(ctx, &CompanionClients{}, cluster, "ns", ""); err == nil {
		t.Fatal("cluster list accepted a namespace")
	}
	if _, err := GetCompanionResource(ctx, &CompanionClients{}, namespaced, "", "name"); err == nil {
		t.Fatal("namespaced detail accepted an empty namespace")
	}
	if _, err := GetCompanionResource(ctx, &CompanionClients{}, cluster, "ns", "name"); err == nil {
		t.Fatal("cluster detail accepted a namespace")
	}
}

func TestCompanionClientsSnapshotConfigWithoutChangingDesktop(t *testing.T) {
	var callsA, callsB int
	serverA := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		callsA++
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"gitVersion":"v1"}`))
	}))
	defer serverA.Close()
	serverB := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		callsB++
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"gitVersion":"v1"}`))
	}))
	defer serverB.Close()
	home := t.TempDir()
	t.Setenv("HOME", home)
	path := filepath.Join(home, ".kube", "config")
	extraPath := filepath.Join(t.TempDir(), "phone-config")
	write := func(phoneServer string) {
		writeTestKubeconfig(t, extraPath, "phone", phoneServer, "phone")
	}
	writeTestKubeconfig(t, path, "desktop", serverA.URL, "desktop")
	write(serverA.URL)
	client, err := NewClient()
	if err != nil {
		t.Fatal(err)
	}
	client.SetExtraKubeconfigPaths([]string{extraPath})
	desktop := client.GetCurrentContext()
	first, err := client.NewCompanionClients(context.Background(), "phone")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := first.Typed.CoreV1().RESTClient().Get().AbsPath("/version").Do(context.Background()).Raw(); err != nil {
		t.Fatal(err)
	}
	write(serverB.URL)
	second, err := client.NewCompanionClients(context.Background(), "phone")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := second.Typed.CoreV1().RESTClient().Get().AbsPath("/version").Do(context.Background()).Raw(); err != nil {
		t.Fatal(err)
	}
	if _, err := first.Typed.CoreV1().RESTClient().Get().AbsPath("/version").Do(context.Background()).Raw(); err != nil {
		t.Fatal(err)
	}
	if callsA != 2 || callsB != 1 || client.GetCurrentContext() != desktop {
		t.Fatalf("A=%d B=%d desktop=%q", callsA, callsB, client.GetCurrentContext())
	}
}

func TestCompanionClientsKeepConcurrentContextsIndependentOfDesktopSwitches(t *testing.T) {
	serverA := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"gitVersion":"A"}`))
	}))
	defer serverA.Close()
	serverB := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"gitVersion":"B"}`))
	}))
	defer serverB.Close()
	home := t.TempDir()
	t.Setenv("HOME", home)
	primary := filepath.Join(home, ".kube", "config")
	extra := filepath.Join(t.TempDir(), "extra")
	writeTestKubeconfig(t, primary, "desktop", serverA.URL, "desktop-token")
	writeTestKubeconfig(t, extra, "phone-b", serverB.URL, "phone-b-token")
	config, err := clientcmd.LoadFromFile(primary)
	if err != nil {
		t.Fatal(err)
	}
	config.Contexts["phone-a"] = &clientcmdapi.Context{Cluster: "desktop-cluster", AuthInfo: "desktop-user"}
	if err := clientcmd.WriteToFile(*config, primary); err != nil {
		t.Fatal(err)
	}
	client, err := NewClient()
	if err != nil {
		t.Fatal(err)
	}
	client.SetExtraKubeconfigPaths([]string{extra})
	a, err := client.NewCompanionClients(context.Background(), "phone-a")
	if err != nil {
		t.Fatal(err)
	}
	b, err := client.NewCompanionClients(context.Background(), "phone-b")
	if err != nil {
		t.Fatal(err)
	}
	if err := client.SwitchContext("phone-b"); err != nil {
		t.Fatal(err)
	}
	var group sync.WaitGroup
	var errA, errB error
	group.Add(2)
	go func() {
		defer group.Done()
		_, errA = a.Typed.CoreV1().RESTClient().Get().AbsPath("/version").Do(context.Background()).Raw()
	}()
	go func() {
		defer group.Done()
		_, errB = b.Typed.CoreV1().RESTClient().Get().AbsPath("/version").Do(context.Background()).Raw()
	}()
	group.Wait()
	if errA != nil || errB != nil {
		t.Fatalf("concurrent explicit requests errors: A=%v B=%v", errA, errB)
	}
	if client.GetCurrentContext() != "phone-b" || a.Context != "phone-a" || b.Context != "phone-b" {
		t.Fatalf("desktop or bundle contexts changed: desktop=%q A=%q B=%q", client.GetCurrentContext(), a.Context, b.Context)
	}
}

func TestCompanionClientRequestCancellationReachesCluster(t *testing.T) {
	started := make(chan struct{})
	cancelled := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { close(started); <-r.Context().Done(); close(cancelled) }))
	defer server.Close()
	home := t.TempDir()
	t.Setenv("HOME", home)
	path := filepath.Join(home, ".kube", "config")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	config := clientcmdapi.NewConfig()
	config.CurrentContext = "phone"
	config.Contexts["phone"] = &clientcmdapi.Context{Cluster: "phone", AuthInfo: "phone"}
	config.Clusters["phone"] = &clientcmdapi.Cluster{Server: server.URL}
	config.AuthInfos["phone"] = &clientcmdapi.AuthInfo{Token: "token"}
	if err := clientcmd.WriteToFile(*config, path); err != nil {
		t.Fatal(err)
	}
	client, err := NewClient()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	clients, err := client.NewCompanionClients(ctx, "phone")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := clients.Typed.CoreV1().RESTClient().Get().AbsPath("/blocked").Do(ctx).Raw()
		done <- err
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("request did not reach cluster")
	}
	cancel()
	select {
	case <-cancelled:
	case <-time.After(time.Second):
		t.Fatal("cluster request did not observe cancellation")
	}
	if err := <-done; err == nil {
		t.Fatal("cancelled request succeeded")
	}
}

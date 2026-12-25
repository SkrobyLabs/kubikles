package companion

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"kubikles/pkg/k8s"

	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

type acceptanceKube struct {
	marker     string
	mu         sync.Mutex
	calls      int
	posts      int
	started    chan struct{}
	cancelled  chan struct{}
	startOnce  sync.Once
	cancelOnce sync.Once
}

func newAcceptanceKube(t *testing.T, marker string) (*acceptanceKube, *httptest.Server) {
	t.Helper()
	kube := &acceptanceKube{marker: marker, started: make(chan struct{}), cancelled: make(chan struct{})}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		kube.mu.Lock()
		kube.calls++
		kube.mu.Unlock()
		pod := map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "pod", "namespace": "ns", "uid": "uid-" + marker, "resourceVersion": "1", "labels": map[string]any{"acceptance": marker}}, "spec": map[string]any{"containers": []any{map[string]any{"name": "app", "image": "example/app:1.0.0"}}}, "status": map[string]any{"phase": "Running", "containerStatuses": []any{map[string]any{"name": "app", "ready": true, "restartCount": 0}}}}
		switch r.URL.Path {
		case "/api":
			writeKubeJSON(w, map[string]any{"versions": []string{"v1"}})
		case "/apis":
			writeKubeJSON(w, map[string]any{"groups": []any{}})
		case "/api/v1":
			writeKubeJSON(w, map[string]any{"groupVersion": "v1", "resources": []any{map[string]any{"name": "pods", "kind": "Pod", "namespaced": true, "verbs": []string{"get", "list"}}}})
		case "/apis/apiextensions.k8s.io/v1/customresourcedefinitions":
			writeKubeJSON(w, map[string]any{"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinitionList", "items": []any{}})
		case "/api/v1/namespaces":
			writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "NamespaceList", "items": []any{map[string]any{"metadata": map[string]any{"name": "ns"}}}})
		case "/api/v1/pods":
			writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "PodList", "items": []any{pod}})
		case "/api/v1/namespaces/ns/pods/pod":
			writeKubeJSON(w, pod)
		case "/api/v1/namespaces/ns/pods/pod/log":
			if r.URL.Query().Get("follow") == "true" {
				kube.startOnce.Do(func() { close(kube.started) })
				<-r.Context().Done()
				kube.cancelOnce.Do(func() { close(kube.cancelled) })
				return
			}
			_, _ = fmt.Fprintf(w, "%s-log\\n", marker)
		case "/api/v1/namespaces/ns/pods/pod/eviction":
			kube.mu.Lock()
			kube.posts++
			kube.mu.Unlock()
			w.WriteHeader(http.StatusCreated)
		default:
			t.Errorf("unexpected acceptance Kubernetes request %s", r.URL.String())
			http.NotFound(w, r)
		}
	}))
	return kube, server
}

func acceptanceKubeClient(t *testing.T, aURL, bURL string) *k8s.Client {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	path := filepath.Join(home, ".kube", "config")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	config := clientcmdapi.NewConfig()
	for name, server := range map[string]string{"ctx-a": aURL, "ctx-b": bURL} {
		cluster, user := "cluster-"+name, "user-"+name
		config.Clusters[cluster] = &clientcmdapi.Cluster{Server: server}
		config.AuthInfos[user] = &clientcmdapi.AuthInfo{Token: "acceptance"}
		config.Contexts[name] = &clientcmdapi.Context{Cluster: cluster, AuthInfo: user}
	}
	config.CurrentContext = "ctx-a"
	if err := clientcmd.WriteToFile(*config, path); err != nil {
		t.Fatal(err)
	}
	client, err := k8s.NewClient()
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func acceptanceHTTPClient(t *testing.T, certificates ...string) *http.Client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	for _, certificate := range certificates {
		pem, err := os.ReadFile(certificate)
		if err != nil || !roots.AppendCertsFromPEM(pem) {
			t.Fatal("cannot load the test certificate")
		}
	}
	client := &http.Client{Jar: jar, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}}}
	t.Cleanup(client.CloseIdleConnections)
	return client
}

func acceptanceRequest(t *testing.T, client *http.Client, method, endpoint string, body string, csrf string) *http.Response {
	t.Helper()
	request, err := http.NewRequest(method, endpoint, http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	if body != "" {
		request.Body = ioNopCloser(body)
		request.Header.Set("Content-Type", "application/json")
	}
	if method != http.MethodGet {
		request.Header.Set("Origin", originOf(t, endpoint))
		request.Header.Set("X-Companion-CSRF", csrf)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	return response
}

func pairAcceptanceClient(t *testing.T, client *http.Client, service *Service) SessionInfo {
	t.Helper()
	invitation, err := service.CreateInvitation()
	if err != nil {
		t.Fatal(err)
	}
	response := acceptanceRequest(t, client, http.MethodPost, service.Status().AdvertisedOrigin+"/companion/api/v1/pair", `{"invitation":"`+strings.TrimPrefix(invitation.URL, service.Status().AdvertisedOrigin+"/companion/#pair=")+`","label":"acceptance"}`, "")
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("pair = %d", response.StatusCode)
	}
	var envelope struct {
		Data SessionInfo `json:"data"`
	}
	if err := json.NewDecoder(response.Body).Decode(&envelope); err != nil {
		t.Fatal(err)
	}
	return envelope.Data
}

func originOf(t *testing.T, endpoint string) string {
	t.Helper()
	parsed, err := url.Parse(endpoint)
	if err != nil {
		t.Fatal(err)
	}
	return parsed.Scheme + "://" + parsed.Host
}

func ioNopCloser(body string) io.ReadCloser { return io.NopCloser(strings.NewReader(body)) }

func acceptanceService(t *testing.T, client *k8s.Client) (*Service, string) {
	t.Helper()
	certificate, key := testCertificate(t)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	service := NewService(fstest.MapFS{"companion/index.html": &fstest.MapFile{Data: []byte("shell")}}, client)
	config := Config{BindAddress: address, AdvertisedOrigin: "https://" + address, CertificatePath: certificate, PrivateKeyPath: key}
	if err := service.Enable(context.Background(), config); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Disable(context.Background()) })
	return service, config.AdvertisedOrigin
}

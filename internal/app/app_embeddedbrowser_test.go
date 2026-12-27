package app

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"

	"kubikles/pkg/k8s"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

type browserTestClient struct {
	uid       string
	sent      int
	deletions []string
	deleteErr error
}

func (c *browserTestClient) GetPod(namespace, name string) (*corev1.Pod, error) {
	return &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: namespace, Name: name, UID: types.UID(c.uid)}}, nil
}

func (c *browserTestClient) ExecCommandInPod(_, _, _ string, _ []string) (string, error) {
	c.sent++
	return "", nil
}

func (c *browserTestClient) ForceDeletePodChecked(_, namespace, name, uid string) error {
	c.deletions = append(c.deletions, namespace+"/"+name+"/"+uid)
	return c.deleteErr
}

func browserPluginApp(t *testing.T) (*App, *browserTestClient) {
	t.Helper()
	a := &App{}
	a.plugins = loadPlugins(a, fstest.MapFS{}, filepath.Join(t.TempDir(), "plugins.json"), "", []bundledPlugin{embeddedBrowserPlugin})
	client := &browserTestClient{uid: "original-uid"}
	a.embeddedBrowser.session = &browserSession{
		EmbeddedBrowserSession: EmbeddedBrowserSession{Status: "running", Namespace: "test", PodName: "kubikles-browser-abc"},
		client:                 client, podUID: client.uid,
	}
	return a, client
}

func TestEmbeddedBrowserPluginRejectsDisableDuringSession(t *testing.T) {
	a, client := browserPluginApp(t)
	id := embeddedBrowserPlugin.id
	a.embeddedBrowser.mu.Lock() // a start, stop or send is in progress
	_, err := a.SetPluginEnabled(id, false)
	a.embeddedBrowser.mu.Unlock()
	if err == nil || !strings.Contains(err.Error(), "busy") {
		t.Fatalf("expected a non-blocking busy error, got %v", err)
	}
	if _, err := a.SetPluginEnabled(id, false); err == nil || !strings.Contains(err.Error(), "Stop") {
		t.Fatalf("running browser allowed disable: %v", err)
	}
	if _, err := os.Stat(a.plugins.path); !os.IsNotExist(err) || !a.GetPlugins()[0].Enabled || len(client.deletions) != 0 {
		t.Fatal("a rejected disable wrote preferences or touched the session")
	}

	client.deleteErr = errors.New("forbidden")
	if err := a.StopEmbeddedBrowser(); err == nil || a.GetEmbeddedBrowserStatus().Status != "error" {
		t.Fatal("failed cleanup should be retryable")
	}
	if _, err := a.SetPluginEnabled(id, false); err == nil {
		t.Fatal("cannot hide a browser awaiting cleanup")
	}
	client.deleteErr = nil
	if err := a.StopEmbeddedBrowser(); err != nil {
		t.Fatal(err)
	}
	if len(client.deletions) != 2 || client.deletions[1] != "test/kubikles-browser-abc/original-uid" {
		t.Fatalf("delete used the wrong identity: %v", client.deletions)
	}
	if _, err := a.SetPluginEnabled(id, false); err != nil {
		t.Fatal(err)
	}
	if _, err := a.StartEmbeddedBrowser("test"); err == nil || !strings.Contains(err.Error(), "disabled") {
		t.Fatalf("start did not check activation: %v", err)
	}
	if a.GetEmbeddedBrowserStatus().Status != "stopped" || a.SendTextToEmbeddedBrowser("text") == nil || a.StopEmbeddedBrowser() == nil {
		t.Fatal("disabled browser exposed an operation")
	}
	if _, err := a.SetPluginEnabled(id, true); err != nil || a.GetEmbeddedBrowserStatus().Status != "stopped" {
		t.Fatalf("expected idle after reactivation: %v", err)
	}
}

func TestEmbeddedBrowserPluginLivePermissionAndIdentity(t *testing.T) {
	a, client := browserPluginApp(t)
	if _, err := a.SetPluginPermission(embeddedBrowserPlugin.id, browserSendText, false); err != nil {
		t.Fatal(err)
	}
	if err := a.SendTextToEmbeddedBrowser("text"); err == nil || !strings.Contains(err.Error(), browserSendText) || client.sent != 0 {
		t.Fatalf("disabled text transfer: %v", err)
	}
	if a.GetEmbeddedBrowserStatus().Status != "running" {
		t.Fatal("revoking permission interrupted the session")
	}
	if _, err := a.SetPluginPermission(embeddedBrowserPlugin.id, browserSendText, true); err != nil {
		t.Fatal(err)
	}
	if err := a.SendTextToEmbeddedBrowser("text"); err != nil || client.sent != 1 {
		t.Fatalf("grant did not take effect: %v", err)
	}
	client.uid = "replacement"
	if err := a.SendTextToEmbeddedBrowser("text"); err == nil || client.sent != 1 {
		t.Fatal("sent text to a replacement pod")
	}
}

func TestEmbeddedBrowserPluginSessionOwnership(t *testing.T) {
	pod := buildBrowserPod("test")
	if pod.Name != "" || pod.GenerateName == "" {
		t.Fatal("browser sessions need distinct pod names")
	}
	for _, gone := range []error{
		apierrors.NewNotFound(schema.GroupResource{Resource: "pods"}, "old"),
		&k8s.ObjectReplacedError{Kind: "Pod", Namespace: "test", Name: "old"},
	} {
		a, client := browserPluginApp(t)
		client.deleteErr = gone
		a.plugins.stopLive(a)
		if err := a.stopBrowser(); err != nil || a.embeddedBrowser.session != nil || len(client.deletions) != 1 {
			t.Fatalf("shutdown did not release the old session: %v", err)
		}
	}
}

// Exercise the real Kubernetes client against a loopback API. The desktop
// changes contexts while the browser is starting. A failed start must clean up
// only the pod returned by the original cluster, without starting a forward.
func TestEmbeddedBrowserPluginStartFailureStaysOnOriginalCluster(t *testing.T) {
	const collection = "/one/api/v1/namespaces/test/pods"
	const pod = collection + "/kubikles-browser-abc"
	var deletes atomic.Int32
	a := &App{portForwardManager: &PortForwardManager{}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "POST " + collection:
			if err := a.k8sClient.SwitchContext("two"); err != nil {
				t.Errorf("switch context: %v", err)
			}
		case "GET " + pod:
		case "DELETE " + pod:
			deletes.Add(1)
		case "GET /two/api/v1": // warmup after the switch
			_, _ = io.WriteString(w, "{}")
			return
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		_, _ = io.WriteString(w, `{"apiVersion":"v1","kind":"Pod","metadata":{"namespace":"test","name":"kubikles-browser-abc","uid":"original-uid"},"status":{"phase":"Failed"}}`)
	}))
	defer srv.Close()

	root := t.TempDir()
	t.Setenv("HOME", root)
	config := clientcmdapi.NewConfig()
	for _, name := range []string{"one", "two"} {
		config.Contexts[name] = &clientcmdapi.Context{Cluster: name}
		config.Clusters[name] = &clientcmdapi.Cluster{Server: srv.URL + "/" + name}
	}
	path := filepath.Join(root, "extra-config")
	if err := clientcmd.WriteToFile(*config, path); err != nil {
		t.Fatal(err)
	}
	client, err := k8s.NewClientForContext("one", []string{path})
	if err != nil {
		t.Fatal(err)
	}
	a.k8sClient = client
	a.plugins = loadPlugins(a, fstest.MapFS{}, filepath.Join(root, "plugins.json"), "", []bundledPlugin{embeddedBrowserPlugin})
	_, err = a.StartEmbeddedBrowser("test")
	client.WaitForWarmup()
	if err == nil || !strings.Contains(err.Error(), "ended prematurely") || client.GetCurrentContext() != "two" {
		t.Fatalf("expected a failed start across a context switch: %v", err)
	}
	if deletes.Load() != 1 || a.GetEmbeddedBrowserStatus().Status != "stopped" {
		t.Fatalf("failed start did not clean up exactly once: %d", deletes.Load())
	}
}

func TestEmbeddedBrowserListenerState(t *testing.T) {
	a, _ := browserPluginApp(t)
	current := a.embeddedBrowser.session
	current.portFwdID = "listener"
	current.LocalPort = 41001
	current.Context = "original"
	active := &ActivePortForward{Config: PortForwardConfig{Context: "original", Namespace: current.Namespace, ResourceName: current.PodName, LocalPort: 41001, RemotePort: browserContainerPort}, Status: "reconnecting", Error: "unreachable"}
	a.portForwardManager = &PortForwardManager{active: map[string]*ActivePortForward{"listener": active}}
	state := a.GetEmbeddedBrowserStatus()
	if state.Context != "original" || state.Listener != "reconnecting" || state.ListenerError != "unreachable" || state.PodUID != "original-uid" {
		t.Fatalf("unexpected browser state %+v", state)
	}
	active.Config.LocalPort++
	if a.GetEmbeddedBrowserStatus().Listener != "error" {
		t.Fatal("unexpected target reported as reachable")
	}
	delete(a.portForwardManager.active, "listener")
	state = a.GetEmbeddedBrowserStatus()
	if state.Listener != "stopped" || state.Status != "running" {
		t.Fatalf("lost pod cleanup ownership %+v", state)
	}
}

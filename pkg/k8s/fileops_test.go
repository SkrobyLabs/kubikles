package k8s

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/apimachinery/pkg/util/httpstream/spdy"
	"k8s.io/apimachinery/pkg/util/remotecommand"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// Answer the three output-only streams of a pod exec request. Commands
// are inspected as data, never passed to a shell or a real cluster.
func replyFileExec(t *testing.T, w http.ResponseWriter, r *http.Request, output string) {
	t.Helper()
	if _, err := httpstream.Handshake(r, w, []string{remotecommand.StreamProtocolV4Name}); err != nil {
		t.Error(err)
		return
	}
	type incoming struct {
		stream httpstream.Stream
		ready  <-chan struct{}
	}
	queue := make(chan incoming, 3)
	conn := spdy.NewResponseUpgrader().UpgradeResponse(w, r, func(s httpstream.Stream, ready <-chan struct{}) error {
		queue <- incoming{s, ready}
		return nil
	})
	if conn == nil {
		t.Error("missing exec connection")
		return
	}
	defer conn.Close()
	streams := map[string]httpstream.Stream{}
	timeout := time.After(5 * time.Second)
	for len(streams) < 3 {
		select {
		case next := <-queue:
			select {
			case <-next.ready:
			case <-timeout:
				t.Error("exec stream was not accepted")
				return
			}
			streams[next.stream.Headers().Get(corev1.StreamType)] = next.stream
		case <-timeout:
			t.Error("missing exec streams")
			return
		}
	}
	for _, kind := range []string{corev1.StreamTypeStdout, corev1.StreamTypeStderr, corev1.StreamTypeError} {
		stream := streams[kind]
		if stream == nil {
			t.Errorf("missing %s stream", kind)
			return
		}
		if kind == corev1.StreamTypeStdout {
			_, _ = io.WriteString(stream, output)
		}
		if kind == corev1.StreamTypeError {
			_, _ = io.WriteString(stream, `{"status":"Success"}`)
		}
		_ = stream.Close()
	}
}

func connectPodFileTestClient(t *testing.T, c *Client, url string) {
	t.Helper()
	cfg := clientcmd.NewDefaultClientConfig(clientcmdapi.Config{}, &clientcmd.ConfigOverrides{
		ClusterInfo: clientcmdapi.Cluster{Server: url},
	})
	restConfig, err := cfg.ClientConfig()
	if err != nil {
		t.Fatal(err)
	}
	cs, err := kubernetes.NewForConfig(restConfig)
	if err != nil {
		t.Fatal(err)
	}
	c.clientset, c.configLoading = cs, cfg
}

func TestPodFileTargetStaysOnOriginalClusterDuringDownload(t *testing.T) {
	c := &Client{currentContext: "dev"}
	commands := make(chan []string, 10)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/namespaces/web/pods/api/exec" || r.URL.Query().Get("container") != "app" {
			t.Errorf("unexpected exec target %s", r.URL)
			http.Error(w, "unknown target", 404)
			return
		}
		cmd := r.URL.Query()["command"]
		commands <- cmd
		switch cmd[0] {
		case "ls":
			replyFileExec(t, w, r, "-rw-r--r-- 1 root root 4 2026-01-01 10:00 notes file\n")
		case "stat":
			// Simulate SwitchContext publishing replacement clients between
			// the size check and the actual download.
			c.mu.Lock()
			c.currentContext, c.clientset, c.configLoading = "other", nil, nil
			c.mu.Unlock()
			replyFileExec(t, w, r, "4\n")
		case "cat":
			replyFileExec(t, w, r, "data")
		case "tar":
			replyFileExec(t, w, r, "archive")
		default:
			t.Errorf("unexpected command %q", cmd)
			http.Error(w, "unknown command", 400)
		}
	}))
	defer server.Close()
	connectPodFileTestClient(t, c, server.URL)
	target := c.PodFileTarget("web", "api", "app")
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	files, err := target.ListFiles(ctx, "/my logs")
	if err != nil || len(files) != 1 || files[0].Name != "notes file" {
		t.Fatalf("listing: %+v, %v", files, err)
	}
	destination := filepath.Join(t.TempDir(), "notes")
	if err := target.DownloadFile(ctx, "/my logs/notes file", destination, nil); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(destination); err != nil || string(data) != "data" || c.GetCurrentContext() != "other" || target.ContextName() != "dev" {
		t.Fatalf("download %q, %v", data, err)
	}
	if err := target.DownloadFiles(ctx, "/my logs", []string{"notes file", "-other"}, destination+".gz", nil); err != nil {
		t.Fatal(err)
	}
	for _, want := range [][]string{
		{"ls", "-laL", "--time-style=long-iso", "/my logs"},
		{"stat", "-c", "%s", "/my logs/notes file"},
		{"cat", "/my logs/notes file"},
		{"tar", "-czf", "-", "-C", "/my logs", "--", "notes file", "-other"},
	} {
		select {
		case cmd := <-commands:
			if !slices.Equal(cmd, want) {
				t.Fatalf("got %q want %q", cmd, want)
			}
		default:
			t.Fatalf("missing command %q", want)
		}
	}
	if len(commands) != 0 {
		t.Error("unexpected extra operations")
	}
}

func TestPodFilesMissingToolsAddsOneHelperForSelectedMounts(t *testing.T) {
	const podPath = "/api/v1/namespaces/web/pods/api"
	var patches atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST " + podPath + "/exec":
			if r.URL.Query().Get("container") != "app" || r.URL.Query().Get("command") != "sh" {
				t.Errorf("unexpected probe %s", r.URL)
			}
			replyFileExec(t, w, r, "missing\n")
			return
		case "GET " + podPath:
		case "PATCH " + podPath + "/ephemeralcontainers":
			var patch corev1.Pod
			if err := json.NewDecoder(r.Body).Decode(&patch); err != nil || len(patch.Spec.EphemeralContainers) != 1 {
				t.Errorf("invalid patch: %+v, %v", patch.Spec, err)
				http.Error(w, "invalid patch", 400)
				return
			}
			ec := patch.Spec.EphemeralContainers[0]
			if ec.Name != EphemeralContainerName || ec.TargetContainerName != "app" || ec.Image != EphemeralContainerImage ||
				len(ec.VolumeMounts) != 1 || ec.VolumeMounts[0].Name != "data" || !ec.VolumeMounts[0].ReadOnly {
				t.Errorf("wrong helper or mount: %+v", ec)
			}
			patches.Add(1)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL)
			http.Error(w, "unknown request", 400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if patches.Load() == 0 {
			_, _ = io.WriteString(w, `{"apiVersion":"v1","kind":"Pod","spec":{"containers":[
				{"name":"sidecar","volumeMounts":[{"name":"other","mountPath":"/logs"}]},
				{"name":"app","volumeMounts":[{"name":"data","mountPath":"/files","readOnly":true}]}]}}`)
		} else {
			_, _ = io.WriteString(w, `{"apiVersion":"v1","kind":"Pod","spec":{"ephemeralContainers":[
				{"name":"kk-file-helper","targetContainerName":"app"}]},
				"status":{"ephemeralContainerStatuses":[{"name":"kk-file-helper","state":{"running":{}}}]}}`)
		}
	}))
	defer server.Close()
	c := &Client{}
	connectPodFileTestClient(t, c, server.URL)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	for i := 0; i < 2; i++ {
		target := c.PodFileTarget("web", "api", "app")
		if !target.UseFileHelper(ctx) || target.container != EphemeralContainerName || patches.Load() != 1 {
			t.Fatalf("attempt %d used %q after %d patches", i, target.container, patches.Load())
		}
	}
}

func TestPodFilesHelperBelongsToSelectedContainer(t *testing.T) {
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Namespace: "web", Name: "api"},
		Spec: corev1.PodSpec{EphemeralContainers: []corev1.EphemeralContainer{{
			EphemeralContainerCommon: corev1.EphemeralContainerCommon{Name: EphemeralContainerName},
			TargetContainerName:      "app",
		}}},
		Status: corev1.PodStatus{EphemeralContainerStatuses: []corev1.ContainerStatus{{
			Name: EphemeralContainerName, State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}},
		}}},
	}
	c := &Client{clientset: fake.NewSimpleClientset(pod)}
	match := c.PodFileTarget("web", "api", "app")
	if exists, running, err := match.hasEphemeralContainer(t.Context()); err != nil || !exists || !running {
		t.Fatalf("helper unavailable: %v", err)
	}
	other := c.PodFileTarget("web", "api", "sidecar")
	if _, running, err := other.hasEphemeralContainer(t.Context()); err == nil || running {
		t.Fatal("shared helper across unrelated containers")
	}
}

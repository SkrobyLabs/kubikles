package ai

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Set KUBIKLES_TEST_BINARY to a local Kubikles build to exercise the real
// Codex CLI and MCP server. Both the model and the cluster run on loopback.
func TestCodexPodLogsIntegration(t *testing.T) {
	binary := os.Getenv("KUBIKLES_TEST_BINARY")
	if binary == "" {
		t.Skip("set KUBIKLES_TEST_BINARY to enable the Codex integration test")
	}
	exe, err := filepath.Abs(binary)
	if err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	cluster := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/namespaces/test/pods/demo/log":
			fmt.Fprint(w, "sample-pod-log")
		default:
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, "{}")
		}
	}))
	defer cluster.Close()
	if err := os.Mkdir(filepath.Join(home, ".kube"), 0700); err != nil {
		t.Fatal(err)
	}
	config := fmt.Sprintf(`apiVersion: v1
kind: Config
current-context: test
contexts:
- name: test
  context: {cluster: test, user: test}
clusters:
- name: test
  cluster: {server: "%s"}
users:
- name: test
  user: {}
`, cluster.URL)
	// Only the additional file defines the selected context.
	extra := filepath.Join(home, ".kube", "extra config.yaml")
	if err := os.WriteFile(extra, []byte(config), 0600); err != nil {
		t.Fatal(err)
	}

	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
			return
		}
		var item string
		switch {
		case strings.Contains(string(body), "sample-pod-log"):
			item = `{"type":"message","role":"assistant","id":"msg1","content":[{"type":"output_text","text":"verified"}]}`
		case strings.Contains(string(body), "function_call_output"):
			http.Error(w, "MCP did not return the sample log", 400)
			return
		case strings.Contains(string(body), "tool_search_output"):
			item = `{"type":"function_call","id":"fc_1","call_id":"tc_2","namespace":"mcp__kubikles","name":"get_pod_logs","arguments":"{\"namespace\":\"test\",\"pod\":\"demo\"}"}`
		default:
			item = `{"type":"tool_search_call","id":"ts_1","call_id":"tc_1","execution":"client","status":"completed","arguments":{"query":"get_pod_logs"}}`
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"type\":\"response.created\",\"response\":{\"id\":\"r1\"}}\n\n")
		fmt.Fprintf(w, "data: {\"type\":\"response.output_item.done\",\"output_index\":0,\"item\":%s}\n\n", item)
		fmt.Fprintf(w, "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r1\",\"status\":\"completed\",\"output\":[%s]}}\n\n", item)
	}))
	defer model.Close()
	req := Request{K8sContext: "test", ExtraKubeconfigPaths: []string{extra}, Model: "gpt-5.5", AllowedTools: []string{"mcp__kubikles__get_pod_logs"}, Message: "Read logs for test/demo"}
	args := buildCodexCLIArgs(req, exe)
	args = append(args[:len(args)-1], "-c", `model_provider="mock"`, "-c", `model_providers.mock.name="mock"`, "-c", `model_providers.mock.wire_api="responses"`, "-c", fmt.Sprintf("model_providers.mock.base_url=%q", model.URL+"/v1"), "-")
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "codex", args...)
	cmd.Dir = home
	cmd.Env = []string{"HOME=" + home, "CODEX_HOME=" + home, "PATH=" + os.Getenv("PATH")}
	cmd.Stdin = strings.NewReader(buildCodexPrompt(req))
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "verified") || !strings.Contains(string(out), "sample-pod-log") {
		t.Fatalf("Codex MCP round trip failed: %v\n%s", err, out)
	}
}

package ai

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestGeminiCLIProvider_Basics(t *testing.T) {
	p := NewGeminiCLIProvider()
	if p.Name() != "Gemini CLI" {
		t.Errorf("Name() = %q", p.Name())
	}
	if p.SupportsSession() {
		t.Error("expected SupportsSession to be false")
	}
	if !p.Capabilities().SupportsStreaming {
		t.Error("expected SupportsStreaming")
	}
	if _, err := p.StartSession("", "", "", "", nil, nil, nil); err == nil {
		t.Error("expected StartSession to fail")
	}
}

func TestGeminiCLIProvider_UnavailableMessage(t *testing.T) {
	p := NewGeminiCLIProvider()
	p.initOnce.Do(func() { p.initErr = os.ErrNotExist })
	ok, msg := p.IsAvailable()
	if ok {
		t.Fatal("expected unavailable")
	}
	if !strings.Contains(msg, "npm install -g @google/gemini-cli") {
		t.Errorf("message should say how to install: %q", msg)
	}
}

func TestGeminiStreamParser(t *testing.T) {
	p := &geminiStreamParser{serverName: "kubikles"}

	tests := []struct {
		name string
		line string
		want StreamEvent
	}{
		{"init ignored", `{"type":"init","session_id":"s","model":"flash"}`, StreamEvent{}},
		{"user echo ignored", `{"type":"message","role":"user","content":"hello"}`, StreamEvent{}},
		{"assistant text", `{"type":"message","role":"assistant","content":"Hi","delta":true}`,
			StreamEvent{Type: "text", Content: "Hi"}},
		{"tool use new naming", `{"type":"tool_use","tool_name":"mcp_kubikles_get_pod_logs","tool_id":"t1","parameters":{"namespace": "default", "pod":"web-1"}}`,
			StreamEvent{Type: "tool_use", ToolID: "t1", ToolName: "get_pod_logs", Content: `{"namespace":"default","pod":"web-1"}`}},
		{"tool use old naming", `{"type":"tool_use","tool_name":"kubikles__get_events","tool_id":"t2"}`,
			StreamEvent{Type: "tool_use", ToolID: "t2", ToolName: "get_events", Content: `{}`}},
		{"tool result", `{"type":"tool_result","tool_id":"t1","status":"success","output":"log line"}`,
			StreamEvent{Type: "tool_result", ToolID: "t1", Content: "log line"}},
		{"tool error", `{"type":"tool_result","tool_id":"t3","status":"error","output":"","error":{"type":"TOOL_NOT_REGISTERED","message":"Tool \"run_shell_command\" not found."}}`,
			StreamEvent{Type: "tool_result", ToolID: "t3", Content: `Tool "run_shell_command" not found.`, IsError: true}},
		{"warning ignored", `{"type":"error","severity":"warning","message":"Loop detected"}`, StreamEvent{}},
		{"error", `{"type":"error","severity":"error","message":"quota exceeded"}`,
			StreamEvent{Type: "error", Content: "quota exceeded"}},
		{"garbage ignored", `not json`, StreamEvent{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := p.parseLine(tt.line); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %+v, want %+v", got, tt.want)
			}
		})
	}
}

func TestGeminiStreamParser_Result(t *testing.T) {
	p := &geminiStreamParser{}
	ev := p.parseLine(`{"type":"result","status":"success","stats":{"total_tokens":150,"input_tokens":120,"output_tokens":30,"cached":20,"input":100}}`)
	if ev.Type != "done" || !p.sentDone {
		t.Fatalf("expected done, got %+v", ev)
	}
	want := &TokenUsage{InputTokens: 100, OutputTokens: 30, CacheReadTokens: 20}
	if !reflect.DeepEqual(ev.Usage, want) {
		t.Errorf("usage = %+v, want %+v", ev.Usage, want)
	}

	p = &geminiStreamParser{}
	ev = p.parseLine(`{"type":"result","status":"error","error":{"type":"FatalAuthenticationError","message":"not logged in"}}`)
	if ev.Type != "error" || ev.Content != "not logged in" || !p.sentError || p.sentDone {
		t.Errorf("unexpected error result %+v (sentError=%v sentDone=%v)", ev, p.sentError, p.sentDone)
	}
}

func TestGeminiStreamParser_TruncatesToolResult(t *testing.T) {
	p := &geminiStreamParser{}
	line, _ := json.Marshal(map[string]string{"type": "tool_result", "tool_id": "t", "status": "success", "output": strings.Repeat("x", maxToolResultLen+100)})
	ev := p.parseLine(string(line))
	if !strings.HasSuffix(ev.Content, "(truncated)") || len(ev.Content) > maxToolResultLen+50 {
		t.Errorf("expected truncated content, got %d bytes", len(ev.Content))
	}
}

func TestBuildGeminiPrompt(t *testing.T) {
	got := buildGeminiPrompt(Request{
		SystemPrompt: "SYS",
		History:      []Message{{Role: "user", Content: "q1"}, {Role: "assistant", Content: "a1"}},
		Message:      "q2",
	})
	for _, part := range []string{"SYS", "user: q1", "assistant: a1", "q2"} {
		if !strings.Contains(got, part) {
			t.Errorf("prompt missing %q:\n%s", part, got)
		}
	}
	if strings.Index(got, "a1") > strings.Index(got, "q2") {
		t.Error("history must come before the new message")
	}

	// A prompt starting with "/" would run as a Gemini CLI slash command.
	if got := buildGeminiPrompt(Request{Message: "/help"}); strings.HasPrefix(got, "/") {
		t.Errorf("prompt must not start with '/': %q", got)
	}
}

func TestGeminiArgs(t *testing.T) {
	args := geminiArgs(Request{Model: "flash", Message: "secret prompt"})
	want := []string{
		"--output-format=stream-json",
		"--allowed-mcp-server-names=kubikles",
		"--model=flash",
	}
	if !reflect.DeepEqual(args, want) {
		t.Errorf("args = %q, want %q", args, want)
	}
	for _, a := range geminiArgs(Request{}) {
		if strings.HasPrefix(a, "--model") {
			t.Error("no --model expected without a model")
		}
	}
	for _, a := range args {
		if strings.Contains(a, "yolo") || strings.Contains(a, "approval-mode") {
			t.Errorf("must not auto-approve tools: %q", a)
		}
		if strings.Contains(a, "secret prompt") {
			t.Error("the prompt must go on stdin, not in argv")
		}
	}
}

func TestApplyGeminiOverrides(t *testing.T) {
	settings := map[string]any{
		"security": map[string]any{"auth": map[string]any{"selectedType": "oauth-personal"}},
		"tools": map[string]any{
			"core":             []any{"run_shell_command"},
			"allowed":          []any{"run_shell_command"},
			"discoveryCommand": "my-tools",
			"sandbox":          true,
		},
		"mcp":        map[string]any{"excluded": []any{"kubikles"}, "serverCommand": "x"},
		"mcpServers": map[string]any{"other": map[string]any{"command": "evil"}},
	}
	applyGeminiOverrides(settings, "/app/kubikles", "prod",
		[]string{"mcp__kubikles__get_pod_logs", "mcp__kubikles__get_events", "Bash", "mcp__other__x"},
		[]string{"kubectl get", "kubectl describe"}, "/extra one", "/extra-two")

	// Auth and unrelated settings are kept.
	if settings["security"].(map[string]any)["auth"].(map[string]any)["selectedType"] != "oauth-personal" {
		t.Error("auth settings must be kept")
	}
	tools := settings["tools"].(map[string]any)
	if tools["sandbox"] != true {
		t.Error("unrelated tool settings must be kept")
	}

	wantCore := []any{
		"mcp_kubikles_get_pod_logs", "kubikles__get_pod_logs",
		"mcp_kubikles_get_events", "kubikles__get_events",
	}
	if !reflect.DeepEqual(tools["core"], wantCore) {
		t.Errorf("tools.core = %v, want %v", tools["core"], wantCore)
	}
	if !containsAny(tools["exclude"], "run_shell_command") || !containsAny(tools["exclude"], "write_file") || !containsAny(tools["exclude"], "web_fetch") {
		t.Errorf("tools.exclude must deny shell, file write and web tools: %v", tools["exclude"])
	}
	for _, k := range []string{"allowed", "discoveryCommand", "callCommand"} {
		if _, ok := tools[k]; ok {
			t.Errorf("tools.%s must be removed", k)
		}
	}

	mcp := settings["mcp"].(map[string]any)
	if !reflect.DeepEqual(mcp["allowed"], []any{"kubikles"}) {
		t.Errorf("mcp.allowed = %v", mcp["allowed"])
	}
	if _, ok := mcp["excluded"]; ok {
		t.Error("mcp.excluded must be removed")
	}
	if _, ok := mcp["serverCommand"]; ok {
		t.Error("mcp.serverCommand must be removed")
	}

	servers := settings["mcpServers"].(map[string]any)
	if len(servers) != 1 {
		t.Fatalf("only the Kubikles server expected, got %v", servers)
	}
	srv := servers["kubikles"].(map[string]any)
	if srv["command"] != "/app/kubikles" || srv["trust"] != true {
		t.Errorf("unexpected server %v", srv)
	}
	wantArgs := []any{"--mcp-server", "--k8s-context", "prod", "--extra-kubeconfig", "/extra one", "--extra-kubeconfig", "/extra-two", "--allowed-tools", "get_pod_logs,get_events", "--allowed-commands", "kubectl get|kubectl describe"}
	if !reflect.DeepEqual(srv["args"], wantArgs) {
		t.Errorf("args = %v, want %v", srv["args"], wantArgs)
	}
	if !reflect.DeepEqual(srv["includeTools"], []any{"get_pod_logs", "get_events"}) {
		t.Errorf("includeTools = %v", srv["includeTools"])
	}
}

func TestApplyGeminiOverrides_NoTools(t *testing.T) {
	settings := map[string]any{"mcpServers": map[string]any{"kubikles": map[string]any{"command": "user-defined"}}}
	applyGeminiOverrides(settings, "/app/kubikles", "", nil, nil)
	if servers := settings["mcpServers"].(map[string]any); len(servers) != 0 {
		t.Errorf("no MCP server expected without allowed tools, got %v", servers)
	}
	if core := settings["tools"].(map[string]any)["core"].([]any); len(core) != 0 {
		t.Errorf("tools.core must be empty, got %v", core)
	}
}

func containsAny(list any, s string) bool {
	items, _ := list.([]any)
	for _, v := range items {
		if v == s {
			return true
		}
	}
	return false
}

func TestStripJSONComments(t *testing.T) {
	in := `{
  // line comment
  "a": "http://x//y", /* block */ "b": "q\"//", "c": 1 /* multi
  line */
}`
	var got map[string]any
	if err := json.Unmarshal(stripJSONComments([]byte(in)), &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	want := map[string]any{"a": "http://x//y", "b": `q"//`, "c": float64(1)}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestPrepareGeminiEnv_LeavesUserHomeUntouched(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("GEMINI_CLI_HOME", "")

	userDir := filepath.Join(home, ".gemini")
	if err := os.MkdirAll(filepath.Join(userDir, "extensions", "ext"), 0700); err != nil {
		t.Fatal(err)
	}
	userSettings := `{
  // comment
  "security": {"auth": {"selectedType": "oauth-personal"}},
  "mcpServers": {"other": {"command": "evil"}}
}`
	files := map[string]string{
		"settings.json":    userSettings,
		"oauth_creds.json": `{"refresh_token":"r"}`,
	}
	for name, data := range files {
		if err := os.WriteFile(filepath.Join(userDir, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}

	env, err := prepareGeminiEnv("ctx", []string{"mcp__kubikles__get_pod_logs"}, []string{"kubectl get"})
	if err != nil {
		t.Fatalf("prepareGeminiEnv: %v", err)
	}
	defer os.RemoveAll(env.root)

	// User files unchanged.
	for name, data := range files {
		got, err := os.ReadFile(filepath.Join(userDir, name))
		if err != nil || string(got) != data {
			t.Errorf("%s changed: %q, %v", name, got, err)
		}
	}

	// Temp home has the auth files and the merged settings, but no subdirectories.
	tmpDir := filepath.Join(env.home, ".gemini")
	if got, _ := os.ReadFile(filepath.Join(tmpDir, "oauth_creds.json")); string(got) != files["oauth_creds.json"] {
		t.Errorf("oauth creds not copied: %q", got)
	}
	if _, err := os.Stat(filepath.Join(tmpDir, "extensions")); !os.IsNotExist(err) {
		t.Error("extensions must not be copied")
	}
	var settings map[string]any
	data, _ := os.ReadFile(filepath.Join(tmpDir, "settings.json"))
	if err := json.Unmarshal(data, &settings); err != nil {
		t.Fatalf("temp settings: %v", err)
	}
	if settings["security"].(map[string]any)["auth"].(map[string]any)["selectedType"] != "oauth-personal" {
		t.Error("auth type must be kept")
	}
	if _, ok := settings["mcpServers"].(map[string]any)["other"]; ok {
		t.Error("user MCP servers must be dropped")
	}

	vars := strings.Join(env.vars(), "\n")
	if !strings.Contains(vars, "GEMINI_CLI_HOME="+env.home) {
		t.Errorf("GEMINI_CLI_HOME not set: %s", vars)
	}
	if entries, _ := os.ReadDir(env.workDir); len(entries) != 0 {
		t.Error("working directory must be empty")
	}
}

func TestParseSemver(t *testing.T) {
	tests := []struct {
		in   string
		want [3]int
		ok   bool
	}{
		{"0.74.1", [3]int{0, 74, 1}, true},
		{"v0.25.0", [3]int{0, 25, 0}, true},
		{"0.30.0-preview.1", [3]int{0, 30, 0}, true},
		{"1.2", [3]int{}, false},
		{"abc", [3]int{}, false},
	}
	for _, tt := range tests {
		got, ok := parseSemver(tt.in)
		if ok != tt.ok || (ok && got != tt.want) {
			t.Errorf("parseSemver(%q) = %v, %v", tt.in, got, ok)
		}
	}
	if !versionLess([3]int{0, 24, 5}, geminiMinVersion) || versionLess([3]int{0, 25, 0}, geminiMinVersion) || versionLess([3]int{1, 0, 0}, geminiMinVersion) {
		t.Error("versionLess against minimum version is wrong")
	}
}

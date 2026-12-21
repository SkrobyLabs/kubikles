package ai

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestCodexCLIProvider_Name(t *testing.T) {
	provider := NewCodexCLIProvider()
	if name := provider.Name(); name != "Codex CLI" {
		t.Errorf("expected name 'Codex CLI', got %q", name)
	}
}

func TestCodexCLIProvider_SupportsSession(t *testing.T) {
	provider := NewCodexCLIProvider()
	if provider.SupportsSession() {
		t.Error("expected SupportsSession to return false")
	}
}

func TestCodexCLIProvider_Capabilities(t *testing.T) {
	provider := NewCodexCLIProvider()
	caps := provider.Capabilities()

	if !caps.SupportsStreaming {
		t.Error("expected SupportsStreaming to be true")
	}
	if caps.SupportsSessions {
		t.Error("expected SupportsSessions to be false")
	}
	if caps.SupportedTools != nil {
		t.Error("expected SupportedTools to be nil")
	}
	if caps.MaxContextLength != 200000 {
		t.Errorf("expected MaxContextLength 200000, got %d", caps.MaxContextLength)
	}
}

func TestMapCodexModel(t *testing.T) {
	tests := []struct {
		input string
		want  string
	}{
		// Deprecated slugs remap to the current default frontier model.
		{"gpt-5.3-codex", "gpt-5.5"},
		{"gpt-5.2-codex", "gpt-5.5"},
		{"gpt-5.2", "gpt-5.5"},
		{"gpt-5.1-codex-max", "gpt-5.5"},
		{"gpt-5-codex", "gpt-5.5"},
		// Deprecated mini slugs remap to the current fast variant.
		{"gpt-5.1-codex-mini", "gpt-5.4-mini"},
		{"gpt-5-codex-mini", "gpt-5.4-mini"},
		// Current slugs and unknown strings pass through unchanged.
		{"gpt-5.5", "gpt-5.5"},
		{"gpt-5.4", "gpt-5.4"},
		{"gpt-5.4-mini", "gpt-5.4-mini"},
		{"gpt-5.3-codex-spark", "gpt-5.3-codex-spark"},
		{"some-custom-model", "some-custom-model"},
		{"", ""},
	}

	for _, tt := range tests {
		t.Run(tt.input, func(t *testing.T) {
			if got := mapCodexModel(tt.input); got != tt.want {
				t.Errorf("mapCodexModel(%q) = %q, want %q", tt.input, got, tt.want)
			}
		})
	}
}

func TestCodexStreamParser_AgentMessage(t *testing.T) {
	parser := &codexStreamParser{}

	line := `{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"Hello world"}}`
	event := parser.parseLine(line)

	if event.Type != "text" {
		t.Errorf("expected type 'text', got %q", event.Type)
	}
	if event.Content != "Hello world" {
		t.Errorf("expected content 'Hello world', got %q", event.Content)
	}
}

func TestCodexStreamParser_AgentMessageEmpty(t *testing.T) {
	parser := &codexStreamParser{}

	line := `{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":""}}`
	event := parser.parseLine(line)

	if event.Type != "" {
		t.Errorf("expected empty type for empty text, got %q", event.Type)
	}
}

func TestCodexStreamParser_NonAgentItem(t *testing.T) {
	parser := &codexStreamParser{}

	line := `{"type":"item.completed","item":{"id":"item_1","type":"command_execution","command":"ls"}}`
	event := parser.parseLine(line)

	if event.Type != "" {
		t.Errorf("expected empty type for non-agent item, got %q", event.Type)
	}
}

func TestCodexStreamParser_TurnCompleted(t *testing.T) {
	parser := &codexStreamParser{}

	line := `{"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,"output_tokens":122}}`
	event := parser.parseLine(line)

	if event.Type != "done" {
		t.Errorf("expected type 'done', got %q", event.Type)
	}
	if !parser.sentDone {
		t.Error("expected sentDone to be true")
	}
	if event.Usage == nil {
		t.Fatal("expected usage to be non-nil")
	}
	if event.Usage.InputTokens != 24763 {
		t.Errorf("expected InputTokens 24763, got %d", event.Usage.InputTokens)
	}
	if event.Usage.CacheReadTokens != 24448 {
		t.Errorf("expected CacheReadTokens 24448, got %d", event.Usage.CacheReadTokens)
	}
	if event.Usage.OutputTokens != 122 {
		t.Errorf("expected OutputTokens 122, got %d", event.Usage.OutputTokens)
	}
}

func TestCodexStreamParser_TurnCompletedNoUsage(t *testing.T) {
	parser := &codexStreamParser{}

	line := `{"type":"turn.completed"}`
	event := parser.parseLine(line)

	if event.Type != "done" {
		t.Errorf("expected type 'done', got %q", event.Type)
	}
	if event.Usage != nil {
		t.Error("expected usage to be nil")
	}
}

func TestCodexStreamParser_TurnFailed(t *testing.T) {
	parser := &codexStreamParser{}

	line := `{"type":"turn.failed","message":"rate limit exceeded"}`
	event := parser.parseLine(line)

	if event.Type != "error" {
		t.Errorf("expected type 'error', got %q", event.Type)
	}
	if event.Content != "rate limit exceeded" {
		t.Errorf("expected content 'rate limit exceeded', got %q", event.Content)
	}
}

func TestCodexStreamParser_TurnFailedNoMessage(t *testing.T) {
	parser := &codexStreamParser{}

	line := `{"type":"turn.failed"}`
	event := parser.parseLine(line)

	if event.Type != "error" {
		t.Errorf("expected type 'error', got %q", event.Type)
	}
	if event.Content != "turn failed" {
		t.Errorf("expected content 'turn failed', got %q", event.Content)
	}
}

func TestCodexStreamParser_Error(t *testing.T) {
	parser := &codexStreamParser{}

	line := `{"type":"error","message":"authentication failed"}`
	event := parser.parseLine(line)

	if event.Type != "error" {
		t.Errorf("expected type 'error', got %q", event.Type)
	}
	if event.Content != "authentication failed" {
		t.Errorf("expected content 'authentication failed', got %q", event.Content)
	}
}

func TestCodexStreamParser_ErrorNoMessage(t *testing.T) {
	parser := &codexStreamParser{}

	line := `{"type":"error"}`
	event := parser.parseLine(line)

	if event.Type != "error" {
		t.Errorf("expected type 'error', got %q", event.Type)
	}
	if event.Content != "unknown error" {
		t.Errorf("expected content 'unknown error', got %q", event.Content)
	}
}

func TestCodexStreamParser_IgnoredEvents(t *testing.T) {
	parser := &codexStreamParser{}

	ignored := []string{
		`{"type":"thread.started","thread_id":"abc123"}`,
		`{"type":"turn.started"}`,
		`{"type":"item.started","item":{"id":"item_1","type":"command_execution"}}`,
	}

	for _, line := range ignored {
		event := parser.parseLine(line)
		if event.Type != "" {
			t.Errorf("expected empty type for %s, got %q", line, event.Type)
		}
	}
}

func TestCodexStreamParser_InvalidJSON(t *testing.T) {
	parser := &codexStreamParser{}

	event := parser.parseLine("not valid json")
	if event.Type != "" {
		t.Errorf("expected empty type for invalid JSON, got %q", event.Type)
	}
}

func TestBuildCodexPrompt_MessageOnly(t *testing.T) {
	req := Request{Message: "What pods are running?"}
	result := buildCodexPrompt(req)

	if result != "What pods are running?" {
		t.Errorf("expected just the message, got %q", result)
	}
}

func TestBuildCodexPrompt_WithSystemPrompt(t *testing.T) {
	req := Request{
		SystemPrompt: "You are a Kubernetes assistant.",
		Message:      "List deployments",
	}
	result := buildCodexPrompt(req)

	if !strings.HasPrefix(result, "You are a Kubernetes assistant.") {
		t.Errorf("expected system prompt at start, got %q", result)
	}
	if !strings.HasSuffix(result, "List deployments") {
		t.Errorf("expected message at end, got %q", result)
	}
}

func TestBuildCodexPrompt_WithHistory(t *testing.T) {
	req := Request{
		SystemPrompt: "System prompt",
		History: []Message{
			{Role: "user", Content: "Hello"},
			{Role: "assistant", Content: "Hi there"},
		},
		Message: "What next?",
	}
	result := buildCodexPrompt(req)

	if !strings.Contains(result, "<conversation_history>") {
		t.Error("expected conversation_history tag")
	}
	if !strings.Contains(result, "user: Hello") {
		t.Error("expected user message in history")
	}
	if !strings.Contains(result, "assistant: Hi there") {
		t.Error("expected assistant message in history")
	}
	if !strings.Contains(result, "</conversation_history>") {
		t.Error("expected closing conversation_history tag")
	}
	if !strings.HasSuffix(result, "What next?") {
		t.Errorf("expected message at end, got %q", result)
	}
}

func TestBuildCodexPrompt_NoHistoryNoSystem(t *testing.T) {
	req := Request{Message: "Hello"}
	result := buildCodexPrompt(req)

	if strings.Contains(result, "<conversation_history>") {
		t.Error("should not include conversation_history when history is empty")
	}
	if result != "Hello" {
		t.Errorf("expected 'Hello', got %q", result)
	}
}

func TestCodexCLIArgs(t *testing.T) {
	SetConfig(DefaultConfig())
	args := buildCodexCLIArgs(Request{Model: "gpt-5.5", K8sContext: "my-context", AllowedTools: []string{"mcp__kubikles__get_pods"}}, "/path with spaces/kubikles")
	joined := strings.Join(args, " ")
	for _, want := range []string{"exec --json", "--skip-git-repo-check", "--ephemeral", "--sandbox read-only", `mcp_servers.kubikles.command="/path with spaces/kubikles"`, `mcp_servers.kubikles.args=["--mcp-server","--k8s-context","my-context","--allowed-tools","get_pods","--allowed-commands",""]`, "--model gpt-5.5 -"} {
		if !strings.Contains(joined, want) {
			t.Errorf("missing %q in %s", want, joined)
		}
	}
	if strings.Contains(joined, "--full-auto") {
		t.Fatal("obsolete --full-auto flag")
	}
}

func TestCodexInstalledCLIFlags(t *testing.T) {
	path, err := exec.LookPath("codex")
	if err != nil {
		t.Skip("codex not installed")
	}
	t.Setenv("CODEX_HOME", t.TempDir())
	args := buildCodexCLIArgs(Request{Model: "gpt-5.5", AllowedTools: []string{"mcp__kubikles__get_pod_logs"}}, os.Args[0])
	cmd := exec.Command(path, append(args, "--help")...)
	cmd.Dir = t.TempDir()
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("codex exec rejected arguments: %v %s", err, out)
	}
}

func TestCodexCLIProcess(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell fixture")
	}
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	t.Setenv("EXPECTED_HOME", home)
	script := filepath.Join(home, "codex")
	body := `#!/bin/sh
[ "$CODEX_HOME" = "$EXPECTED_HOME" ] || exit 2
[ "$(cat)" = "hello" ] || exit 3
case "$*" in
  *broken*) echo "bad model" >&2; exit 4 ;;
esac
echo '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}'
echo '{"type":"turn.completed"}'
`
	if err := os.WriteFile(script, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	p := NewCodexCLIProvider()
	p.initOnce.Do(func() { p.cliPath = script })
	var events []StreamEvent
	collect := func(ev StreamEvent) { events = append(events, ev) }
	if err := p.SendMessage(context.Background(), Request{Message: "hello"}, collect); err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 || events[0].Content != "ok" || events[1].Type != "done" {
		t.Fatalf("events: %+v", events)
	}
	err := p.SendMessage(context.Background(), Request{Message: "hello", Model: "broken"}, collect)
	if err == nil || !strings.Contains(err.Error(), "bad model") {
		t.Fatalf("missing stderr: %v", err)
	}
}

func TestCodexToolDiscoveryAndApproval(t *testing.T) {
	req := Request{AllowedTools: []string{"Bash", "mcp__kubikles__get_pod_logs"}, Message: "Check this pod"}
	flags := strings.Join(buildCodexCLIArgs(req, "kubikles"), " ")
	for _, want := range []string{"--ignore-user-config", "features.shell_tool=false", `web_search="disabled"`, `mcp_servers.kubikles.enabled_tools=["get_pod_logs"]`, "mcp_servers.kubikles.required=true", `mcp_servers.kubikles.default_tools_approval_mode="approve"`} {
		if !strings.Contains(flags, want) {
			t.Errorf("missing %q in %s", want, flags)
		}
	}
	prompt := buildCodexPrompt(req)
	if !strings.Contains(prompt, "tool_search") || !strings.Contains(prompt, "get_pod_logs") || strings.Contains(prompt, "Bash") {
		t.Errorf("unexpected prompt %s", prompt)
	}
	req.AllowedTools = nil
	if args := buildCodexCLIArgs(req, "kubikles"); strings.Contains(strings.Join(args, " "), "mcp_servers.") {
		t.Errorf("empty allowlist started MCP: %v", args)
	}
}

func TestCodexMCPEvents(t *testing.T) {
	p := codexStreamParser{}
	start := p.parseLine(`{"type":"item.started","item":{"id":"item_1","type":"mcp_tool_call","server":"kubikles","tool":"get_pod_logs","arguments":{"pod":"demo"}}}`)
	if start.Type != "tool_use" || start.ToolName != "get_pod_logs" || start.ToolID != "item_1" || start.Content != `{"pod":"demo"}` {
		t.Fatalf("start: %+v", start)
	}
	result := p.parseLine(`{"type":"item.completed","item":{"id":"item_1","type":"mcp_tool_call","tool":"get_pod_logs","result":{"content":[{"type":"text","text":"sample log"}]}}}`)
	if result.Type != "tool_result" || result.ToolID != start.ToolID || result.Content != "sample log" || result.IsError {
		t.Fatalf("result: %+v", result)
	}
	failure := p.parseLine(`{"type":"item.completed","item":{"id":"item_2","type":"mcp_tool_call","error":{"message":"interactive approval is unavailable"}}}`)
	if !failure.IsError || failure.Content != "interactive approval is unavailable" {
		t.Fatalf("failure: %+v", failure)
	}
}

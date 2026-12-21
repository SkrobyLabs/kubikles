package ai

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestClaudeCLIProvider_Basics(t *testing.T) {
	p := NewClaudeCLIProvider()
	if p.Name() != "Claude Code CLI" {
		t.Errorf("unexpected name %q", p.Name())
	}
	if p.SupportsSession() {
		t.Error("expected SupportsSession to return false")
	}
	if !p.Capabilities().SupportsStreaming {
		t.Error("expected SupportsStreaming to be true")
	}
	if _, err := p.StartSession("", "", "", "", nil, nil, nil); err == nil {
		t.Error("expected StartSession to fail")
	}
}

func TestClaudeCLIProvider_UnavailableMessage(t *testing.T) {
	p := &ClaudeCLIProvider{}
	p.initOnce.Do(func() { p.initErr = os.ErrNotExist })
	ok, msg := p.IsAvailable()
	if ok {
		t.Fatal("expected provider to be unavailable")
	}
	if !strings.Contains(msg, "Install") || !strings.Contains(msg, "log in") {
		t.Errorf("message should say how to install and log in, got %q", msg)
	}
}

func argValue(args []string, flag string) (string, bool) {
	for i, a := range args {
		if a == flag && i+1 < len(args) {
			return args[i+1], true
		}
	}
	return "", false
}

func TestBuildClaudeCLIArgs(t *testing.T) {
	req := Request{
		Model:        "opus",
		SystemPrompt: "be helpful",
		AllowedTools: []string{"mcp__kubikles__get_pod_logs", "Bash", "mcp__kubikles__list_resources", "mcp__kubikles__"},
	}
	args := buildClaudeCLIArgs(req, "/tmp/x/mcp.json", "/tmp/x/system-prompt.md")

	for _, want := range []string{"-p", "--verbose", "--strict-mcp-config", "--no-session-persistence", "--include-partial-messages", "--disable-slash-commands"} {
		if !slices.Contains(args, want) {
			t.Errorf("missing %s in %v", want, args)
		}
	}
	checks := map[string]string{
		"--output-format":      "stream-json",
		"--mcp-config":         "/tmp/x/mcp.json",
		"--tools":              "",
		"--setting-sources":    "",
		"--model":              "opus",
		"--system-prompt-file": "/tmp/x/system-prompt.md",
		"--allowedTools":       "mcp__kubikles__get_pod_logs,mcp__kubikles__list_resources",
	}
	for flag, want := range checks {
		got, ok := argValue(args, flag)
		if !ok || got != want {
			t.Errorf("%s = %q (present %v), want %q", flag, got, ok, want)
		}
	}
}

func TestBuildClaudeCLIArgs_NoToolsNoModel(t *testing.T) {
	args := buildClaudeCLIArgs(Request{AllowedTools: []string{"Bash", "Edit"}}, "/m.json", "")
	for _, flag := range []string{"--allowedTools", "--model", "--system-prompt", "--system-prompt-file"} {
		if slices.Contains(args, flag) {
			t.Errorf("did not expect %s in %v", flag, args)
		}
	}
}

func TestWriteClaudeMCPConfig(t *testing.T) {
	dir := t.TempDir()
	path, err := writeClaudeMCPConfig(dir, "prod", []string{"mcp__kubikles__get_pod_logs", "Bash"}, []string{"kubectl get", "helm list"}, "/extra one", "/extra-two")
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
		t.Errorf("expected 0600, got %v", info.Mode().Perm())
	}
	var cfg claudeMCPConfig
	data, _ := os.ReadFile(path)
	if err := json.Unmarshal(data, &cfg); err != nil {
		t.Fatal(err)
	}
	if len(cfg.MCPServers) != 1 {
		t.Fatalf("expected exactly one MCP server, got %v", cfg.MCPServers)
	}
	srv, ok := cfg.MCPServers["kubikles"]
	if !ok {
		t.Fatalf("expected kubikles server, got %v", cfg.MCPServers)
	}
	want := []string{"--mcp-server", "--k8s-context", "prod", "--extra-kubeconfig", "/extra one", "--extra-kubeconfig", "/extra-two", "--allowed-tools", "get_pod_logs", "--allowed-commands", "kubectl get|helm list"}
	if !slices.Equal(srv.Args, want) {
		t.Errorf("args = %v, want %v", srv.Args, want)
	}
	if srv.Command == "" {
		t.Error("expected command to be set")
	}
}

func TestWriteClaudeMCPConfig_NoAllowedTools(t *testing.T) {
	path, err := writeClaudeMCPConfig(t.TempDir(), "", []string{"Bash"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var cfg claudeMCPConfig
	data, _ := os.ReadFile(path)
	if err := json.Unmarshal(data, &cfg); err != nil {
		t.Fatal(err)
	}
	if len(cfg.MCPServers) != 0 {
		t.Errorf("expected no MCP servers, got %v", cfg.MCPServers)
	}
}

func TestClaudeStreamParser_ToolFlow(t *testing.T) {
	p := newClaudeStreamParser()
	lines := []string{
		`{"type":"system","subtype":"init","tools":["mcp__kubikles__get_pod_logs"]}`,
		`{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Let me "}}}`,
		`{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"check."}}}`,
		`{"type":"stream_event","event":{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"pod\""}}}`,
		`{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"Let me check."},{"type":"tool_use","id":"tu1","name":"mcp__kubikles__get_pod_logs","input":{"pod": "web-1",  "namespace":"default"}}]}}`,
		`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu1","content":[{"type":"text","text":"line1"},{"type":"text","text":"line2"}]}]}}`,
		`{"type":"assistant","message":{"id":"m2","content":[{"type":"text","text":"Logs look fine."}]}}`,
		`{"type":"result","subtype":"success","is_error":false,"result":"Logs look fine.","total_cost_usd":0.0123,"usage":{"input_tokens":10,"output_tokens":20,"cache_read_input_tokens":30,"cache_creation_input_tokens":40}}`,
	}
	var events []StreamEvent
	for _, l := range lines {
		events = append(events, p.parseLine(l)...)
	}

	want := []StreamEvent{
		{Type: "text", Content: "Let me "},
		{Type: "text", Content: "check."},
		{Type: "tool_use", ToolID: "tu1", ToolName: "get_pod_logs", Content: `{"pod":"web-1","namespace":"default"}`},
		{Type: "tool_result", ToolID: "tu1", ToolName: "get_pod_logs", Content: "line1\nline2"},
	}
	if len(events) != len(want)+1 {
		t.Fatalf("got %d events: %+v", len(events), events)
	}
	for i, w := range want {
		if events[i] != w {
			t.Errorf("event %d = %+v, want %+v", i, events[i], w)
		}
	}
	done := events[len(events)-1]
	if done.Type != "done" || done.Usage == nil {
		t.Fatalf("expected done with usage, got %+v", done)
	}
	if *done.Usage != (TokenUsage{InputTokens: 10, OutputTokens: 20, CacheReadTokens: 30, CacheCreationTokens: 40, CostUSD: 0.0123}) {
		t.Errorf("unexpected usage %+v", *done.Usage)
	}
	if !p.sentDone || p.sentError {
		t.Errorf("sentDone=%v sentError=%v", p.sentDone, p.sentError)
	}
}

func TestClaudeStreamParser_FullTextWithoutDeltas(t *testing.T) {
	p := newClaudeStreamParser()
	events := p.parseLine(`{"type":"assistant","message":{"id":"m1","content":[{"type":"thinking","thinking":""},{"type":"text","text":"Hello"}]}}`)
	if len(events) != 1 || events[0].Type != "text" || events[0].Content != "Hello" {
		t.Errorf("unexpected events %+v", events)
	}
}

func TestClaudeStreamParser_ToolResultStringAndError(t *testing.T) {
	p := newClaudeStreamParser()
	events := p.parseLine(`{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"x","content":"denied","is_error":true}]}}`)
	if len(events) != 1 || events[0].Content != "denied" || !events[0].IsError {
		t.Errorf("unexpected events %+v", events)
	}
	if events := p.parseLine(`{"type":"user","message":{"content":"plain text"}}`); len(events) != 0 {
		t.Errorf("expected no events for plain user text, got %+v", events)
	}
}

func TestClaudeStreamParser_ErrorResult(t *testing.T) {
	p := newClaudeStreamParser()
	events := p.parseLine(`{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login"}`)
	if len(events) != 2 || events[0].Type != "error" || events[1].Type != "done" {
		t.Fatalf("unexpected events %+v", events)
	}
	if events[0].Content != "Not logged in · Please run /login" {
		t.Errorf("unexpected error %q", events[0].Content)
	}

	p = newClaudeStreamParser()
	events = p.parseLine(`{"type":"result","subtype":"error_max_turns","is_error":true}`)
	if len(events) != 2 || !strings.Contains(events[0].Content, "error_max_turns") {
		t.Errorf("unexpected events %+v", events)
	}
}

func TestClaudeStreamParser_IgnoresGarbage(t *testing.T) {
	p := newClaudeStreamParser()
	for _, l := range []string{"not json", `{"type":"rate_limit_event"}`, `{"type":"system","subtype":"init"}`} {
		if events := p.parseLine(l); len(events) != 0 {
			t.Errorf("expected no events for %q, got %+v", l, events)
		}
	}
}

func TestBuildHistoryPrompt(t *testing.T) {
	got := buildHistoryPrompt([]Message{{Role: "user", Content: "q1"}, {Role: "assistant", Content: "a1"}}, "q2")
	want := "<conversation_history>\nuser: q1\nassistant: a1\n</conversation_history>\n\nq2"
	if got != want {
		t.Errorf("got %q, want %q", got, want)
	}
	if got := buildHistoryPrompt(nil, "q"); got != "q" {
		t.Errorf("got %q", got)
	}
}

func TestLimitedBuffer(t *testing.T) {
	var b limitedBuffer
	_, _ = b.Write([]byte(strings.Repeat("a", stderrLimit)))
	_, _ = b.Write([]byte("tail"))
	if s := b.String(); len(s) != stderrLimit || !strings.HasSuffix(s, "tail") {
		t.Errorf("unexpected buffer length %d", len(s))
	}
}

// fakeClaude writes a shell script that records its arguments, working
// directory and stdin, then prints the given stream-json output.
func fakeClaude(t *testing.T, output string, exitCode int) (cli, record string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell script fake CLI is not supported on Windows")
	}
	dir := t.TempDir()
	record = filepath.Join(dir, "record")
	outFile := filepath.Join(dir, "out.jsonl")
	if err := os.WriteFile(outFile, []byte(output), 0600); err != nil {
		t.Fatal(err)
	}
	script := "#!/bin/sh\n" +
		"{ pwd; for a in \"$@\"; do printf '%s\\n' \"ARG:$a\"; done; ls; cat mcp.json; echo; echo SYSTEM:; cat system-prompt.md 2>/dev/null; echo; echo STDIN:; cat; } > '" + record + "'\n" +
		"cat '" + outFile + "'\n" +
		"echo 'boom on stderr' >&2\n" +
		"exit " + string(rune('0'+exitCode)) + "\n"
	cli = filepath.Join(dir, "claude")
	if err := os.WriteFile(cli, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	return cli, record
}

func TestClaudeCLIProvider_SendMessage(t *testing.T) {
	out := `{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"answer"}]}}` + "\n" +
		`{"type":"result","subtype":"success","is_error":false,"total_cost_usd":0.5,"usage":{"input_tokens":1,"output_tokens":2}}` + "\n"
	cli, record := fakeClaude(t, out, 0)

	p := &ClaudeCLIProvider{}
	p.initOnce.Do(func() { p.cliPath = cli })

	var events []StreamEvent
	err := p.SendMessage(context.Background(), Request{
		Message:      "follow-up",
		SystemPrompt: "sys",
		Model:        "sonnet",
		History:      []Message{{Role: "user", Content: "first"}, {Role: "assistant", Content: "reply"}},
		K8sContext:   "ctx",
		AllowedTools: []string{"mcp__kubikles__get_pod_logs"},
	}, func(e StreamEvent) { events = append(events, e) })
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 || events[0].Content != "answer" || events[1].Type != "done" || events[1].Usage.CostUSD != 0.5 {
		t.Fatalf("unexpected events %+v", events)
	}

	rec, err := os.ReadFile(record)
	if err != nil {
		t.Fatal(err)
	}
	s := string(rec)
	cwd := strings.SplitN(s, "\n", 2)[0]
	if !strings.Contains(filepath.Base(cwd), "kubikles-claude-") {
		t.Errorf("expected temp working dir, got %q", cwd)
	}
	if _, err := os.Stat(cwd); !os.IsNotExist(err) {
		t.Errorf("expected temp dir %q to be removed, stat err = %v", cwd, err)
	}
	for _, want := range []string{"ARG:--model\nARG:sonnet", "ARG:--tools\nARG:\n", "SYSTEM:\nsys\n", `"kubikles"`, "--allowed-tools", "STDIN:\n<conversation_history>\nuser: first\nassistant: reply\n</conversation_history>\n\nfollow-up"} {
		if !strings.Contains(s, want) {
			t.Errorf("record missing %q:\n%s", want, s)
		}
	}
	if strings.Contains(s, "ARG:follow-up") {
		t.Error("prompt should be passed on stdin, not as an argument")
	}
}

func TestClaudeCLIProvider_SendMessageExitError(t *testing.T) {
	cli, _ := fakeClaude(t, "", 3)
	p := &ClaudeCLIProvider{}
	p.initOnce.Do(func() { p.cliPath = cli })

	var events []StreamEvent
	if err := p.SendMessage(context.Background(), Request{Message: "hi"}, func(e StreamEvent) { events = append(events, e) }); err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 || events[0].Type != "error" || !strings.Contains(events[0].Content, "boom on stderr") || events[1].Type != "done" {
		t.Errorf("unexpected events %+v", events)
	}
}

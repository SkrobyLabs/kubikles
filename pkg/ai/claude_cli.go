package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

// ClaudeCLIProvider implements Provider using the Claude Code CLI (`claude`)
// in headless print mode. It uses the user's existing Claude login.
//
// Each turn runs one `claude -p` process that:
//   - gets only the Kubikles MCP server (temporary --mcp-config plus --strict-mcp-config),
//   - has no built-in Claude Code tools (--tools ""), so no shell, file or web access,
//   - loads no user, project or local settings (--setting-sources ""), so user hooks
//     and permission rules do not apply,
//   - does not save the session (--no-session-persistence), so nothing is written
//     to the user's transcript store in ~/.claude.
//
// Because sessions are not persisted, conversation context is passed through
// Request.History in the prompt, like the Codex CLI provider.
type ClaudeCLIProvider struct {
	cliPath  string // resolved path to claude binary
	initOnce sync.Once
	initErr  error
}

// NewClaudeCLIProvider creates a new Claude Code CLI provider.
func NewClaudeCLIProvider() *ClaudeCLIProvider {
	return &ClaudeCLIProvider{}
}

func (c *ClaudeCLIProvider) Name() string {
	return "Claude Code CLI"
}

func (c *ClaudeCLIProvider) resolveCLI() (string, error) {
	c.initOnce.Do(func() {
		path, err := findClaudeCLI()
		if err != nil {
			c.initErr = err
			return
		}
		c.cliPath = path
	})
	return c.cliPath, c.initErr
}

func (c *ClaudeCLIProvider) IsAvailable() (bool, string) {
	path, err := c.resolveCLI()
	if err != nil {
		return false, "Claude Code CLI not found. Install it from https://claude.com/product/claude-code (or run: npm install -g @anthropic-ai/claude-code), then run `claude` once to log in."
	}
	return true, fmt.Sprintf("Claude Code CLI found at %s", path)
}

// SupportsSession returns false — each turn is a separate `claude -p` process.
func (c *ClaudeCLIProvider) SupportsSession() bool {
	return false
}

// Capabilities returns the provider's capabilities.
func (c *ClaudeCLIProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		SupportsStreaming: true,
		SupportsSessions:  false,
		SupportedTools:    nil,
		MaxContextLength:  200000,
	}
}

// StartSession is not supported. The manager uses sendMessageOneShot instead.
func (c *ClaudeCLIProvider) StartSession(_, _, _, _ string, _, _ []string, _ func(StreamEvent)) (Session, error) {
	return nil, fmt.Errorf("claude CLI provider does not support persistent sessions")
}

func (c *ClaudeCLIProvider) SendMessage(ctx context.Context, req Request, onChunk func(StreamEvent)) error {
	cliPath, err := c.resolveCLI()
	if err != nil {
		return fmt.Errorf("claude CLI not found: %w", err)
	}

	// The temp dir holds the MCP config and is the working directory, so no
	// project CLAUDE.md, .mcp.json or settings are picked up.
	tempDir, err := os.MkdirTemp("", "kubikles-claude-*")
	if err != nil {
		return fmt.Errorf("failed to create temp dir: %w", err)
	}
	defer os.RemoveAll(tempDir)

	mcpConfigPath, err := writeClaudeMCPConfig(tempDir, req.K8sContext, req.AllowedTools, req.AllowedCommands)
	if err != nil {
		return err
	}

	// The system prompt goes through a file, not an argument: it is long and
	// multi-line, and an npm install on Windows runs claude.cmd through cmd.exe,
	// which cuts arguments at a newline.
	systemPromptPath := ""
	if req.SystemPrompt != "" {
		systemPromptPath = filepath.Join(tempDir, "system-prompt.md")
		if err := os.WriteFile(systemPromptPath, []byte(req.SystemPrompt), 0600); err != nil {
			return fmt.Errorf("failed to write system prompt: %w", err)
		}
	}

	cmd := exec.CommandContext(ctx, cliPath, buildClaudeCLIArgs(req, mcpConfigPath, systemPromptPath)...)
	cmd.Dir = tempDir
	// The prompt goes through stdin: it can be long (history) and should not show in ps.
	cmd.Stdin = strings.NewReader(buildHistoryPrompt(req.History, req.Message))
	var stderr limitedBuffer
	cmd.Stderr = &stderr

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fmt.Errorf("failed to create stdout pipe: %w", err)
	}

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("failed to start claude CLI: %w", err)
	}

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 0, 256*1024), 16*1024*1024)

	parser := newClaudeStreamParser()
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		for _, event := range parser.parseLine(line) {
			onChunk(event)
		}
	}

	if err := scanner.Err(); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		onChunk(StreamEvent{Type: "error", Content: fmt.Sprintf("stream read error: %v", err)})
		// Drain so the process is not blocked writing to a full pipe.
		_, _ = io.Copy(io.Discard, stdout)
	}

	if err := cmd.Wait(); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		// A failed result line already carries the reason; only report the exit otherwise.
		if !parser.sentError {
			msg := fmt.Sprintf("claude CLI exited with error: %v", err)
			if detail := strings.TrimSpace(stderr.String()); detail != "" {
				msg += ": " + detail
			}
			onChunk(StreamEvent{Type: "error", Content: msg})
		}
	}

	if !parser.sentDone {
		onChunk(StreamEvent{Type: "done"})
	}
	return nil
}

// buildClaudeCLIArgs returns the CLI arguments for one headless turn.
// systemPromptPath is empty when there is no system prompt.
func buildClaudeCLIArgs(req Request, mcpConfigPath, systemPromptPath string) []string {
	args := []string{
		"-p",
		"--output-format", "stream-json",
		"--verbose", // required by stream-json in print mode
		"--include-partial-messages",
		"--no-session-persistence",
		"--setting-sources", "",
		"--strict-mcp-config",
		"--mcp-config", mcpConfigPath,
		"--tools", "", // no built-in tools (shell, file edit, web)
		// The user's message is the prompt: without this, a message such as
		// "/foo" would run a slash command or skill (which can run shell commands).
		"--disable-slash-commands",
	}

	if tools := claudeMCPAllowedTools(req.AllowedTools); len(tools) > 0 {
		args = append(args, "--allowedTools", strings.Join(tools, ","))
	}
	if req.Model != "" {
		args = append(args, "--model", req.Model)
	}
	if systemPromptPath != "" {
		args = append(args, "--system-prompt-file", systemPromptPath)
	}
	return args
}

// claudeMCPAllowedTools returns the Kubikles MCP tool names from allowedTools.
// Names without the MCP prefix are dropped: built-in tools are never allowed.
func claudeMCPAllowedTools(allowedTools []string) []string {
	prefix := GetConfig().MCPPrefix
	var out []string
	for _, t := range allowedTools {
		if strings.HasPrefix(t, prefix) && len(t) > len(prefix) {
			out = append(out, t)
		}
	}
	return out
}

// claudeMCPConfig is the --mcp-config file format.
type claudeMCPConfig struct {
	MCPServers map[string]claudeMCPServer `json:"mcpServers"`
}

type claudeMCPServer struct {
	Type    string   `json:"type"`
	Command string   `json:"command"`
	Args    []string `json:"args"`
}

// writeClaudeMCPConfig writes an MCP config into dir that defines only the
// Kubikles MCP server. With no allowed Kubikles tools, no server is defined.
func writeClaudeMCPConfig(dir, k8sContext string, allowedTools, allowedCommands []string) (string, error) {
	cfg := claudeMCPConfig{MCPServers: map[string]claudeMCPServer{}}

	if len(claudeMCPAllowedTools(allowedTools)) > 0 {
		exePath, err := os.Executable()
		if err != nil {
			return "", fmt.Errorf("failed to get executable path: %w", err)
		}
		cfg.MCPServers[GetConfig().MCPServerName] = claudeMCPServer{
			Type:    "stdio",
			Command: exePath,
			Args:    kubiklesMCPServerArgs(k8sContext, allowedTools, allowedCommands),
		}
	}

	data, err := json.Marshal(cfg)
	if err != nil {
		return "", fmt.Errorf("failed to encode MCP config: %w", err)
	}
	path := filepath.Join(dir, "mcp.json")
	if err := os.WriteFile(path, data, 0600); err != nil {
		return "", fmt.Errorf("failed to write MCP config: %w", err)
	}
	return path, nil
}

// kubiklesMCPServerArgs returns the arguments for `kubikles --mcp-server`.
// The server enforces the tool and command allowlists itself.
func kubiklesMCPServerArgs(k8sContext string, allowedTools, allowedCommands []string) []string {
	args := []string{"--mcp-server"}
	if k8sContext != "" {
		args = append(args, "--k8s-context", k8sContext)
	}

	prefix := GetConfig().MCPPrefix
	var shortNames []string
	for _, t := range allowedTools {
		if strings.HasPrefix(t, prefix) {
			shortNames = append(shortNames, strings.TrimPrefix(t, prefix))
		}
	}
	if len(shortNames) > 0 {
		args = append(args, "--allowed-tools", strings.Join(shortNames, ","))
	}

	// Always pass the command allowlist so the server does not fall back to defaults.
	args = append(args, "--allowed-commands", strings.Join(allowedCommands, "|"))
	return args
}

// claudeStreamLine is one line of `claude -p --output-format stream-json` output.
type claudeStreamLine struct {
	Type    string          `json:"type"` // "system", "assistant", "user", "stream_event", "result"
	Subtype string          `json:"subtype,omitempty"`
	Message *claudeMessage  `json:"message,omitempty"`
	Event   *claudeAPIEvent `json:"event,omitempty"` // stream_event only

	// result only
	IsError      bool         `json:"is_error,omitempty"`
	Result       string       `json:"result,omitempty"`
	TotalCostUSD float64      `json:"total_cost_usd,omitempty"`
	Usage        *claudeUsage `json:"usage,omitempty"`
	Errors       []string     `json:"errors,omitempty"`
}

type claudeMessage struct {
	ID      string          `json:"id"`
	Content json.RawMessage `json:"content"` // array of blocks, or a string for plain user text
}

type claudeContentBlock struct {
	Type string `json:"type"` // "text", "thinking", "tool_use", "tool_result"
	Text string `json:"text,omitempty"`

	// tool_use
	ID    string          `json:"id,omitempty"`
	Name  string          `json:"name,omitempty"`
	Input json.RawMessage `json:"input,omitempty"`

	// tool_result
	ToolUseID string          `json:"tool_use_id,omitempty"`
	Content   json.RawMessage `json:"content,omitempty"` // string or array of text blocks
	IsError   bool            `json:"is_error,omitempty"`
}

// claudeAPIEvent is the raw Messages API stream event inside a stream_event line.
type claudeAPIEvent struct {
	Type  string `json:"type"`
	Delta *struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"delta,omitempty"`
}

type claudeUsage struct {
	InputTokens              int `json:"input_tokens"`
	OutputTokens             int `json:"output_tokens"`
	CacheReadInputTokens     int `json:"cache_read_input_tokens"`
	CacheCreationInputTokens int `json:"cache_creation_input_tokens"`
}

// claudeStreamParser turns stream-json lines into StreamEvents.
//   - stream_event text_delta  → "text" (token streaming)
//   - assistant text blocks    → "text" (only when no deltas were streamed)
//   - assistant tool_use       → "tool_use"
//   - user tool_result         → "tool_result"
//   - result                   → "done" with usage and cost, preceded by "error" on failure
type claudeStreamParser struct {
	toolNames    map[string]string // tool_use id → short tool name
	streamedText bool              // text arrived as deltas; skip full text blocks
	sentDone     bool
	sentError    bool
}

func newClaudeStreamParser() *claudeStreamParser {
	return &claudeStreamParser{toolNames: make(map[string]string)}
}

func (p *claudeStreamParser) parseLine(line string) []StreamEvent {
	var msg claudeStreamLine
	if err := json.Unmarshal([]byte(line), &msg); err != nil {
		return nil
	}

	switch msg.Type {
	case "stream_event":
		if msg.Event != nil && msg.Event.Type == "content_block_delta" &&
			msg.Event.Delta != nil && msg.Event.Delta.Type == "text_delta" && msg.Event.Delta.Text != "" {
			p.streamedText = true
			return []StreamEvent{{Type: "text", Content: msg.Event.Delta.Text}}
		}
	case "assistant":
		return p.parseAssistant(msg.Message)
	case "user":
		return p.parseUser(msg.Message)
	case "result":
		return p.parseResult(&msg)
	}
	return nil
}

func (p *claudeStreamParser) parseAssistant(m *claudeMessage) []StreamEvent {
	blocks := decodeClaudeBlocks(m)
	var events []StreamEvent
	for _, b := range blocks {
		switch b.Type {
		case "text":
			if !p.streamedText && b.Text != "" {
				events = append(events, StreamEvent{Type: "text", Content: b.Text})
			}
		case "tool_use":
			name := strings.TrimPrefix(b.Name, GetConfig().MCPPrefix)
			p.toolNames[b.ID] = name
			input := "{}"
			if len(b.Input) > 0 {
				input = compactJSON(b.Input)
			}
			events = append(events, StreamEvent{Type: "tool_use", ToolID: b.ID, ToolName: name, Content: input})
		}
	}
	return events
}

func (p *claudeStreamParser) parseUser(m *claudeMessage) []StreamEvent {
	var events []StreamEvent
	for _, b := range decodeClaudeBlocks(m) {
		if b.Type != "tool_result" {
			continue
		}
		events = append(events, StreamEvent{
			Type:     "tool_result",
			ToolID:   b.ToolUseID,
			ToolName: p.toolNames[b.ToolUseID],
			Content:  truncateForUI(claudeToolResultText(b.Content), toolResultTruncateLimit),
			IsError:  b.IsError,
		})
	}
	return events
}

func (p *claudeStreamParser) parseResult(msg *claudeStreamLine) []StreamEvent {
	var events []StreamEvent
	if msg.IsError || (msg.Subtype != "" && msg.Subtype != "success") {
		errMsg := strings.TrimSpace(msg.Result)
		if errMsg == "" && len(msg.Errors) > 0 {
			errMsg = strings.Join(msg.Errors, "; ")
		}
		if errMsg == "" {
			errMsg = "claude CLI turn failed"
			if msg.Subtype != "" {
				errMsg += " (" + msg.Subtype + ")"
			}
		}
		p.sentError = true
		events = append(events, StreamEvent{Type: "error", Content: errMsg})
	}

	usage := &TokenUsage{CostUSD: msg.TotalCostUSD}
	if msg.Usage != nil {
		usage.InputTokens = msg.Usage.InputTokens
		usage.OutputTokens = msg.Usage.OutputTokens
		usage.CacheReadTokens = msg.Usage.CacheReadInputTokens
		usage.CacheCreationTokens = msg.Usage.CacheCreationInputTokens
	}
	p.sentDone = true
	return append(events, StreamEvent{Type: "done", Usage: usage})
}

// decodeClaudeBlocks returns the content blocks of a message. Plain string
// content (not used for tool traffic) yields no blocks.
func decodeClaudeBlocks(m *claudeMessage) []claudeContentBlock {
	if m == nil || len(m.Content) == 0 {
		return nil
	}
	var blocks []claudeContentBlock
	if err := json.Unmarshal(m.Content, &blocks); err != nil {
		return nil
	}
	return blocks
}

// claudeToolResultText flattens tool_result content (a string or text blocks).
func claudeToolResultText(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		return s
	}
	var blocks []claudeContentBlock
	if err := json.Unmarshal(raw, &blocks); err != nil {
		return string(raw)
	}
	var parts []string
	for _, b := range blocks {
		if b.Type == "text" {
			parts = append(parts, b.Text)
		}
	}
	return strings.Join(parts, "\n")
}

// limitedBuffer keeps the last stderrLimit bytes written to it.
type limitedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

const stderrLimit = 4096

func (b *limitedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.buf.Write(p)
	if over := b.buf.Len() - stderrLimit; over > 0 {
		b.buf.Next(over)
	}
	return len(p), nil
}

func (b *limitedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// findClaudeCLI searches for the claude CLI binary in PATH and common locations.
func findClaudeCLI() (string, error) {
	if path, err := exec.LookPath("claude"); err == nil {
		return path, nil
	}

	home, _ := os.UserHomeDir()
	candidates := []string{
		filepath.Join(home, ".local", "bin", "claude"),
		filepath.Join(home, ".claude", "local", "claude"),
		filepath.Join(home, ".npm-global", "bin", "claude"),
		"/usr/local/bin/claude",
	}
	if runtime.GOOS == "darwin" {
		candidates = append(candidates, "/opt/homebrew/bin/claude")
	}
	if runtime.GOOS == "windows" {
		if appData := os.Getenv("APPDATA"); appData != "" {
			candidates = append(candidates, filepath.Join(appData, "npm", "claude.cmd"))
		}
		candidates = append(candidates, filepath.Join(home, ".local", "bin", "claude.exe"))
	}

	for _, path := range candidates {
		if info, err := os.Stat(path); err == nil && !info.IsDir() {
			return path, nil
		}
	}

	return "", fmt.Errorf("claude CLI binary not found in PATH or common locations")
}

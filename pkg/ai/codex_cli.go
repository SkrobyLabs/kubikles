package ai

import (
	"bufio"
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

// CodexCLIProvider implements Provider using the OpenAI Codex CLI subprocess.
type CodexCLIProvider struct {
	cliPath  string // resolved path to codex binary
	initOnce sync.Once
	initErr  error
}

// NewCodexCLIProvider creates a new Codex CLI provider.
func NewCodexCLIProvider() *CodexCLIProvider {
	return &CodexCLIProvider{}
}

func (c *CodexCLIProvider) Name() string {
	return "Codex CLI"
}

// mapCodexModel remaps deprecated Codex model slugs (possibly saved in older
// config) to current equivalents. Unknown/current names pass through unchanged.
func mapCodexModel(name string) string {
	switch name {
	case "gpt-5.3-codex", "gpt-5.2-codex", "gpt-5.2", "gpt-5.1-codex-max", "gpt-5-codex":
		return "gpt-5.5"
	case "gpt-5.1-codex-mini", "gpt-5-codex-mini":
		return "gpt-5.4-mini"
	default:
		return name
	}
}

func (c *CodexCLIProvider) resolveCLI() (string, error) {
	c.initOnce.Do(func() {
		path, err := findCodexCLI()
		if err != nil {
			c.initErr = err
			return
		}
		c.cliPath = path
	})
	return c.cliPath, c.initErr
}

func (c *CodexCLIProvider) IsAvailable() (bool, string) {
	path, err := c.resolveCLI()
	if err != nil {
		return false, "Codex CLI not found. Install it from https://github.com/openai/codex"
	}

	return true, fmt.Sprintf("Codex CLI found at %s", path)
}

// SupportsSession returns false — Codex CLI does not support persistent bidirectional sessions.
func (c *CodexCLIProvider) SupportsSession() bool {
	return false
}

// Capabilities returns the provider's capabilities.
func (c *CodexCLIProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		SupportsStreaming: true,
		SupportsSessions:  false,
		SupportedTools:    nil,
		MaxContextLength:  200000,
	}
}

// StartSession is not supported by Codex CLI. The manager uses sendMessageOneShot instead.
func (c *CodexCLIProvider) StartSession(_, _, _, _ string, _, _ []string, _ func(StreamEvent)) (Session, error) {
	return nil, fmt.Errorf("codex CLI does not support persistent sessions")
}

func (c *CodexCLIProvider) SendMessage(ctx context.Context, req Request, onChunk func(StreamEvent)) error {
	cliPath, err := c.resolveCLI()
	if err != nil {
		return fmt.Errorf("codex CLI not found: %w", err)
	}

	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("resolve Kubikles MCP executable: %w", err)
	}
	dir, err := os.MkdirTemp("", "kubikles-codex-*")
	if err != nil {
		return fmt.Errorf("create Codex workspace: %w", err)
	}
	defer os.RemoveAll(dir)

	cmd := exec.CommandContext(ctx, cliPath, buildCodexCLIArgs(req, exe)...)
	cmd.Dir = dir
	cmd.Stdin = strings.NewReader(buildCodexPrompt(req))
	var stderr limitedBuffer
	cmd.Stderr = &stderr

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fmt.Errorf("failed to create stdout pipe: %w", err)
	}

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("failed to start codex CLI: %w", err)
	}

	// Read stdout line by line and parse streaming JSONL
	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 0, 256*1024), 16*1024*1024)

	parser := &codexStreamParser{}
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}

		event := parser.parseLine(line)
		if event.Type != "" {
			onChunk(event)
		}
	}

	if scanner.Err() != nil {
		_, _ = io.Copy(io.Discard, stdout)
	}
	waitErr := cmd.Wait()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("read Codex stream: %w", err)
	}
	if waitErr != nil {
		if detail := strings.TrimSpace(stderr.String()); detail != "" {
			return fmt.Errorf("codex CLI: %w: %s", waitErr, detail)
		}
		return fmt.Errorf("codex CLI: %w", waitErr)
	}

	// Ensure done is always sent
	if !parser.sentDone {
		onChunk(StreamEvent{Type: "done"})
	}
	return nil
}

// codexStreamEvent represents the JSONL structure from Codex CLI --json output.
type codexStreamEvent struct {
	Type string `json:"type"`
	// For item events
	Item *codexItem `json:"item,omitempty"`
	// For turn.completed
	Usage *codexUsage `json:"usage,omitempty"`
	// For error events
	Message string `json:"message,omitempty"`
	Error   *struct {
		Message string `json:"message"`
	} `json:"error"`
}

type codexItem struct {
	ID        string          `json:"id"`
	Type      string          `json:"type"` // "agent_message", "command_execution", "reasoning", etc.
	Text      string          `json:"text"`
	Tool      string          `json:"tool"`
	Arguments json.RawMessage `json:"arguments"`
	Error     *struct {
		Message string `json:"message"`
	} `json:"error"`
	Result *struct {
		Content []struct {
			Text string `json:"text"`
		} `json:"content"`
		IsError bool `json:"isError"`
	} `json:"result"`
}

type codexUsage struct {
	InputTokens       int `json:"input_tokens"`
	CachedInputTokens int `json:"cached_input_tokens"`
	OutputTokens      int `json:"output_tokens"`
}

// codexStreamParser tracks state across streaming JSONL lines from Codex CLI.
// Codex --json format emits:
//   - "thread.started", "turn.started" — lifecycle events (ignored)
//   - "item.started", "item.completed" — MCP calls, results and assistant text
//   - "turn.completed" — end of turn with usage stats
//   - "turn.failed" — turn error
//   - "error" — top-level error
type codexStreamParser struct {
	sentDone bool
}

func (p *codexStreamParser) parseLine(line string) StreamEvent {
	var msg codexStreamEvent
	if err := json.Unmarshal([]byte(line), &msg); err != nil {
		return StreamEvent{}
	}

	if item := msg.Item; item != nil && item.Type == "mcp_tool_call" {
		event := StreamEvent{ToolID: item.ID, ToolName: item.Tool}
		switch msg.Type {
		case "item.started":
			event.Type = "tool_use"
			event.Content = string(item.Arguments)
		case "item.completed":
			event.Type = "tool_result"
			if item.Error != nil {
				event.IsError = true
				event.Content = item.Error.Message
			} else if item.Result != nil {
				event.IsError = item.Result.IsError
				var parts []string
				for _, c := range item.Result.Content {
					parts = append(parts, c.Text)
				}
				event.Content = truncateForUI(strings.Join(parts, "\n"), toolResultTruncateLimit)
			}
		}
		return event
	}
	switch msg.Type {
	case "item.completed":
		if msg.Item != nil && msg.Item.Type == "agent_message" && msg.Item.Text != "" {
			return StreamEvent{Type: "text", Content: msg.Item.Text}
		}
	case "turn.completed":
		var usage *TokenUsage
		if msg.Usage != nil {
			usage = &TokenUsage{
				InputTokens:     msg.Usage.InputTokens,
				OutputTokens:    msg.Usage.OutputTokens,
				CacheReadTokens: msg.Usage.CachedInputTokens,
			}
		}
		p.sentDone = true
		return StreamEvent{Type: "done", Usage: usage}
	case "turn.failed":
		errMsg := "turn failed"
		if msg.Error != nil && msg.Error.Message != "" {
			errMsg = msg.Error.Message
		}
		if msg.Message != "" {
			errMsg = msg.Message
		}
		return StreamEvent{Type: "error", Content: errMsg}
	case "error":
		errMsg := "unknown error"
		if msg.Message != "" {
			errMsg = msg.Message
		}
		return StreamEvent{Type: "error", Content: errMsg}
	}

	// Ignore: thread.started, turn.started, item.started, and other item types
	return StreamEvent{}
}

// buildCodexPrompt constructs a single prompt string from the request.
// Since Codex exec is stateless, we embed system prompt and conversation history.
func buildCodexPrompt(req Request) string {
	if names := mcpShortNames(req.AllowedTools); len(names) > 0 {
		req.SystemPrompt = strings.TrimSpace(req.SystemPrompt + "\n\n" + fmt.Sprintf(
			"Enabled Kubikles MCP tools: %s. These tools may be deferred. If a tool is not visible, use tool_search with its exact short name (for example get_pod_logs), then call the returned tool in the mcp__%s namespace. Listing MCP resources does not list tools. For pod logs pass namespace and pod separately. If discovery or a call fails, report the actual error instead of asking the user to enable an already enabled tool.",
			strings.Join(names, ", "), GetConfig().MCPServerName))
	}
	return buildPromptWithHistory(req)
}

func buildPromptWithHistory(req Request) string {
	if req.SystemPrompt == "" {
		return buildHistoryPrompt(req.History, req.Message)
	}
	return req.SystemPrompt + "\n\n" + buildHistoryPrompt(req.History, req.Message)
}

// buildHistoryPrompt prefixes message with the earlier turns, for stateless
// CLI providers that start a new process per turn.
func buildHistoryPrompt(history []Message, message string) string {
	var sb strings.Builder

	if len(history) > 0 {
		sb.WriteString("<conversation_history>\n")
		for _, msg := range history {
			sb.WriteString(msg.Role)
			sb.WriteString(": ")
			sb.WriteString(msg.Content)
			sb.WriteString("\n")
		}
		sb.WriteString("</conversation_history>\n\n")
	}

	sb.WriteString(message)
	return sb.String()
}

// Keep the login in CODEX_HOME, but exclude personal projects and MCP servers.
// Only Kubikles can use non-interactive approval, with both allowlists enforced.
func buildCodexCLIArgs(req Request, exe string) []string {
	args := []string{"exec", "--json", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check", "--sandbox", "read-only",
		"-c", "features.shell_tool=false", "-c", `web_search="disabled"`}
	if names := mcpShortNames(req.AllowedTools); len(names) > 0 {
		server := "mcp_servers." + GetConfig().MCPServerName
		mcpArgs, _ := json.Marshal(kubiklesMCPArgs(req.K8sContext, names, req.AllowedCommands, req.ExtraKubeconfigPaths...))
		enabled, _ := json.Marshal(names)
		args = append(args, "-c", fmt.Sprintf("%s.command=%q", server, exe), "-c", server+".args="+string(mcpArgs),
			"-c", server+".enabled_tools="+string(enabled), "-c", server+".required=true",
			"-c", server+`.default_tools_approval_mode="approve"`)
	}
	switch req.CLIOption {
	case "low", "medium", "high", "xhigh":
		args = append(args, "-c", fmt.Sprintf("model_reasoning_effort=%q", req.CLIOption))
	}
	if req.Model != "" {
		args = append(args, "--model", mapCodexModel(req.Model))
	}
	return append(args, "-")
}

// findCodexCLI searches for the codex CLI binary in PATH and common locations.
func findCodexCLI() (string, error) {
	// First check PATH
	if path, err := exec.LookPath("codex"); err == nil {
		return path, nil
	}

	// Check common install locations
	home, _ := os.UserHomeDir()
	candidates := []string{
		"/usr/local/bin/codex",
		filepath.Join(home, ".local", "bin", "codex"),
		filepath.Join(home, ".npm-global", "bin", "codex"),
	}

	if runtime.GOOS == "darwin" {
		candidates = append(candidates, "/opt/homebrew/bin/codex")
	}

	for _, path := range candidates {
		if _, err := os.Stat(path); err == nil {
			return path, nil
		}
	}

	return "", fmt.Errorf("codex CLI binary not found in PATH or common locations")
}

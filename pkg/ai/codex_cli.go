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
}

type codexItem struct {
	ID   string `json:"id"`
	Type string `json:"type"` // "agent_message", "command_execution", "reasoning", etc.
	Text string `json:"text"` // present for agent_message
}

type codexUsage struct {
	InputTokens       int `json:"input_tokens"`
	CachedInputTokens int `json:"cached_input_tokens"`
	OutputTokens      int `json:"output_tokens"`
}

// codexStreamParser tracks state across streaming JSONL lines from Codex CLI.
// Codex --json format emits:
//   - "thread.started", "turn.started" — lifecycle events (ignored)
//   - "item.started", "item.completed" — item events; we extract text from agent_message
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

// Override only this server for the current invocation. Codex manages its own
// authentication (including token refresh) in the original CODEX_HOME.
func buildCodexCLIArgs(req Request, exe string) []string {
	server := "mcp_servers." + GetConfig().MCPServerName
	mcpArgs, _ := json.Marshal(kubiklesMCPServerArgs(req.K8sContext, req.AllowedTools, req.AllowedCommands))
	args := []string{"exec", "--json", "--ephemeral", "--skip-git-repo-check", "--sandbox", "workspace-write",
		"-c", fmt.Sprintf("%s.command=%q", server, exe),
		"-c", server + ".args=" + string(mcpArgs)}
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

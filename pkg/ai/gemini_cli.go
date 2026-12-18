package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// GeminiCLIProvider implements Provider using the Google Gemini CLI (`gemini`)
// in headless mode. Each turn runs one `gemini --output-format stream-json`
// process with the prompt on stdin. The CLI gets an isolated home directory (a copy of the
// user's top-level ~/.gemini files, so the existing login keeps working) and a
// settings file that turns off every built-in Gemini CLI tool and configures
// only the Kubikles MCP server. The user's ~/.gemini is never written.
type GeminiCLIProvider struct {
	cliPath  string // resolved path to gemini binary
	initOnce sync.Once
	initErr  error
}

// NewGeminiCLIProvider creates a new Gemini CLI provider.
func NewGeminiCLIProvider() *GeminiCLIProvider {
	return &GeminiCLIProvider{}
}

func (g *GeminiCLIProvider) Name() string {
	return "Gemini CLI"
}

func (g *GeminiCLIProvider) resolveCLI() (string, error) {
	g.initOnce.Do(func() {
		path, err := findGeminiCLI()
		if err != nil {
			g.initErr = err
			return
		}
		g.cliPath = path
	})
	return g.cliPath, g.initErr
}

// geminiMinVersion is the first Gemini CLI release that honours
// GEMINI_CLI_HOME. Older releases would read and write the user's ~/.gemini
// and ignore the isolated settings, so they are reported as unavailable.
var geminiMinVersion = [3]int{0, 25, 0}

func (g *GeminiCLIProvider) IsAvailable() (bool, string) {
	path, err := g.resolveCLI()
	if err != nil {
		return false, "Gemini CLI not found. Install it with `npm install -g @google/gemini-cli` " +
			"(see https://github.com/google-gemini/gemini-cli), then run `gemini` once to log in."
	}
	version, err := geminiCLIVersion(path)
	if err != nil {
		return false, fmt.Sprintf("Gemini CLI at %s did not report its version: %v", path, err)
	}
	if v, ok := parseSemver(version); !ok || versionLess(v, geminiMinVersion) {
		return false, fmt.Sprintf("Gemini CLI %s is too old; Kubikles needs %d.%d.%d or later. "+
			"Update it with `npm install -g @google/gemini-cli@latest`.",
			version, geminiMinVersion[0], geminiMinVersion[1], geminiMinVersion[2])
	}
	return true, fmt.Sprintf("Gemini CLI %s found at %s", version, path)
}

// geminiVersionCache caches `gemini --version` per binary path and mtime;
// the CLI is a Node program and takes about a second to start.
var geminiVersionCache sync.Map // key string -> string

func geminiCLIVersion(path string) (string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	key := fmt.Sprintf("%s|%d|%d", path, info.ModTime().UnixNano(), info.Size())
	if v, ok := geminiVersionCache.Load(key); ok {
		return v.(string), nil
	}
	// Even `--version` writes state files to the CLI home; point it at a
	// throwaway directory so the user's ~/.gemini is untouched.
	tmpHome, err := os.MkdirTemp("", "kubikles-gemini-version-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmpHome)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "--version")
	cmd.Dir = tmpHome
	cmd.Env = append(os.Environ(), "GEMINI_CLI_HOME="+tmpHome)
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	version := strings.TrimSpace(lastLines(strings.TrimSpace(string(out)), 1))
	geminiVersionCache.Store(key, version)
	return version, nil
}

// parseSemver parses "major.minor.patch" with an optional "v" prefix and
// pre-release or build suffix.
func parseSemver(s string) ([3]int, bool) {
	var v [3]int
	s = strings.TrimPrefix(strings.TrimSpace(s), "v")
	if i := strings.IndexAny(s, "-+ "); i >= 0 {
		s = s[:i]
	}
	parts := strings.Split(s, ".")
	if len(parts) != 3 {
		return v, false
	}
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return v, false
		}
		v[i] = n
	}
	return v, true
}

func versionLess(a, b [3]int) bool {
	for i := range a {
		if a[i] != b[i] {
			return a[i] < b[i]
		}
	}
	return false
}

// SupportsSession returns false — each turn is a separate headless run.
func (g *GeminiCLIProvider) SupportsSession() bool {
	return false
}

// Capabilities returns the provider's capabilities.
func (g *GeminiCLIProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		SupportsStreaming: true,
		SupportsSessions:  false,
		SupportedTools:    nil,
		MaxContextLength:  1000000,
	}
}

// StartSession is not supported. The manager uses sendMessageOneShot instead.
func (g *GeminiCLIProvider) StartSession(_, _, _, _ string, _, _ []string, _ func(StreamEvent)) (Session, error) {
	return nil, fmt.Errorf("gemini CLI does not support persistent sessions")
}

func (g *GeminiCLIProvider) SendMessage(ctx context.Context, req Request, onChunk func(StreamEvent)) error {
	cliPath, err := g.resolveCLI()
	if err != nil {
		return fmt.Errorf("gemini CLI not found: %w", err)
	}

	// The isolated environment is required: without it the CLI would run with
	// the user's own settings, built-in tools and MCP servers. Fail the turn
	// instead of falling back.
	env, err := prepareGeminiEnv(req.K8sContext, req.AllowedTools, req.AllowedCommands)
	if err != nil {
		return fmt.Errorf("failed to prepare Gemini CLI environment: %w", err)
	}
	defer os.RemoveAll(env.root)

	cmd := exec.CommandContext(ctx, cliPath, geminiArgs(req)...)
	cmd.Dir = env.workDir
	// The prompt goes on stdin, not in argv: argv has size limits, and on
	// Windows the npm `gemini.cmd` shim would let cmd.exe interpret quotes and
	// metacharacters in it (the prompt includes cluster data such as logs).
	// A non-TTY stdin puts the CLI in headless mode.
	cmd.Stdin = strings.NewReader(buildGeminiPrompt(req))
	cmd.Env = append(os.Environ(), env.vars()...)
	var stderr bytes.Buffer
	cmd.Stderr = &limitedWriter{buf: &stderr, max: 8 * 1024}
	// After the process exits or is killed, do not wait long for any child
	// process that still holds its output open.
	cmd.WaitDelay = 5 * time.Second

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fmt.Errorf("failed to create stdout pipe: %w", err)
	}

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("failed to start gemini CLI: %w", err)
	}

	// Unblock the reader when the turn is cancelled, even if a child process
	// keeps the pipe open.
	finished := make(chan struct{})
	defer close(finished)
	go func() {
		select {
		case <-ctx.Done():
			_ = stdout.Close()
		case <-finished:
		}
	}()

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 0, 256*1024), 16*1024*1024)

	parser := &geminiStreamParser{serverName: GetConfig().MCPServerName}
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		if event := parser.parseLine(line); event.Type != "" {
			onChunk(event)
		}
	}

	if err := scanner.Err(); err != nil {
		if ctx.Err() != nil {
			_ = cmd.Wait()
			return ctx.Err()
		}
		// Stdout is no longer read, so the CLI could block on a full pipe and
		// cmd.Wait would never return. Stop it.
		_ = cmd.Process.Kill()
		parser.sentError = true
		onChunk(StreamEvent{Type: "error", Content: fmt.Sprintf("stream read error: %v", err)})
	}

	if err := cmd.Wait(); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		// The CLI reports most failures as a result/error event before exiting
		// non-zero; only add a generic error when it reported nothing.
		if !parser.sentError {
			msg := fmt.Sprintf("gemini CLI exited with error: %v", err)
			if s := strings.TrimSpace(stderr.String()); s != "" {
				msg += ": " + lastLines(s, 5)
			}
			onChunk(StreamEvent{Type: "error", Content: msg})
		}
	}

	if !parser.sentDone {
		onChunk(StreamEvent{Type: "done"})
	}
	return nil
}

// geminiArgs builds the CLI arguments for one headless turn. Values use the
// --flag=value form so a value that starts with "-" is not read as a flag.
func geminiArgs(req Request) []string {
	args := []string{
		"--output-format=stream-json",
		// Only the Kubikles MCP server; user and extension servers are dropped.
		"--allowed-mcp-server-names=" + GetConfig().MCPServerName,
	}
	if req.Model != "" {
		args = append(args, "--model="+req.Model)
	}
	return args
}

// geminiEnv is the isolated environment for one Gemini CLI run.
type geminiEnv struct {
	root    string // temp root, removed after the run
	home    string // GEMINI_CLI_HOME (contains .gemini/)
	workDir string // empty working directory (no project settings or files)
}

func (e *geminiEnv) vars() []string {
	return []string{
		"GEMINI_CLI_HOME=" + e.home,
		// The working directory is an empty temp dir we created.
		"GEMINI_CLI_TRUST_WORKSPACE=true",
		// Run in one process instead of relaunching a child Node process, so
		// cancelling the turn stops the whole CLI.
		"GEMINI_CLI_NO_RELAUNCH=true",
	}
}

// prepareGeminiEnv creates the temp home and working directory for one run.
// The caller must os.RemoveAll(env.root).
func prepareGeminiEnv(k8sContext string, allowedTools, allowedCommands []string) (*geminiEnv, error) {
	root, err := os.MkdirTemp("", "kubikles-gemini-*")
	if err != nil {
		return nil, fmt.Errorf("failed to create temp dir: %w", err)
	}
	env := &geminiEnv{
		root:    root,
		home:    filepath.Join(root, "home"),
		workDir: filepath.Join(root, "work"),
	}
	fail := func(err error) (*geminiEnv, error) {
		os.RemoveAll(root)
		return nil, err
	}

	dotGemini := filepath.Join(env.home, ".gemini")
	for _, dir := range []string{dotGemini, env.workDir} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return fail(fmt.Errorf("failed to create %s: %w", dir, err))
		}
	}

	// Copy the user's top-level ~/.gemini files (auth tokens, selected auth
	// type, installation id) so the existing login works. Subdirectories
	// (extensions, policies, chat history, skills) are not copied.
	if realDir := geminiHomeDir(); realDir != "" {
		copyTopLevelFiles(realDir, dotGemini)
	}

	exePath, err := os.Executable()
	if err != nil {
		return fail(fmt.Errorf("failed to get executable path: %w", err))
	}

	// The copied user settings keep auth and model preferences; our overrides
	// replace everything that controls tools and MCP servers.
	settingsPath := filepath.Join(dotGemini, "settings.json")
	settings := readGeminiSettings(settingsPath)
	applyGeminiOverrides(settings, exePath, k8sContext, allowedTools, allowedCommands)
	data, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return fail(fmt.Errorf("failed to encode settings: %w", err))
	}
	if err := os.WriteFile(settingsPath, data, 0600); err != nil {
		return fail(fmt.Errorf("failed to write settings: %w", err))
	}
	return env, nil
}

// geminiDisabledTools are the Gemini CLI built-in tools that can run commands,
// change files or reach the web. The tools.core allowlist already keeps every
// built-in tool from being registered; this list is a second guard through the
// policy engine in case a CLI version treats the core list differently.
var geminiDisabledTools = []string{
	"run_shell_command",
	"write_file",
	"replace",
	"edit",
	"web_fetch",
	"google_web_search",
	"read_file",
	"read_many_files",
	"list_directory",
	"glob",
	"grep_search",
	"search_file_content",
	"save_memory",
	"activate_skill",
	"invoke_agent",
}

// applyGeminiOverrides sets the tool and MCP settings for one run on top of
// the user's settings.
func applyGeminiOverrides(settings map[string]any, exePath, k8sContext string, allowedTools, allowedCommands []string) {
	cfg := GetConfig()

	tools, _ := settings["tools"].(map[string]any)
	if tools == nil {
		tools = map[string]any{}
	}
	shortNames := mcpShortNames(allowedTools)

	// tools.core is an allowlist: built-in tools (shell, file, web, agents)
	// not on it are never registered, and recent CLI versions also drop MCP
	// tools not on it. List only the allowed Kubikles tools, in the qualified
	// forms the CLI versions use ("mcp_kubikles_x", older "kubikles__x").
	core := []any{}
	for _, name := range shortNames {
		core = append(core, "mcp_"+cfg.MCPServerName+"_"+name, cfg.MCPServerName+"__"+name)
	}
	tools["core"] = core
	tools["exclude"] = toAnySlice(geminiDisabledTools)
	// No auto-approved tools, custom tool discovery or call commands from user settings.
	delete(tools, "allowed")
	delete(tools, "discoveryCommand")
	delete(tools, "callCommand")
	settings["tools"] = tools

	mcp, _ := settings["mcp"].(map[string]any)
	if mcp == nil {
		mcp = map[string]any{}
	}
	mcp["allowed"] = []any{cfg.MCPServerName}
	delete(mcp, "excluded")
	delete(mcp, "serverCommand")
	settings["mcp"] = mcp

	// Replace the user's MCP servers with the Kubikles server only.
	servers := map[string]any{}
	if len(shortNames) > 0 {
		servers[cfg.MCPServerName] = map[string]any{
			"command": exePath,
			"args":    toAnySlice(kubiklesMCPArgs(k8sContext, shortNames, allowedCommands)),
			// Calls need no confirmation (headless runs cannot confirm);
			// the server and includeTools limit what can be called.
			"trust":        true,
			"includeTools": toAnySlice(shortNames),
		}
	}
	settings["mcpServers"] = servers
}

// mcpShortNames returns the Kubikles MCP tool names (without prefix) in allowedTools.
func mcpShortNames(allowedTools []string) []string {
	prefix := GetConfig().MCPPrefix
	var names []string
	for _, t := range allowedTools {
		if strings.HasPrefix(t, prefix) {
			if name := strings.TrimPrefix(t, prefix); name != "" {
				names = append(names, name)
			}
		}
	}
	return names
}

// kubiklesMCPArgs builds the arguments for `kubikles --mcp-server`.
func kubiklesMCPArgs(k8sContext string, shortNames, allowedCommands []string) []string {
	args := []string{"--mcp-server"}
	if k8sContext != "" {
		args = append(args, "--k8s-context", k8sContext)
	}
	if len(shortNames) > 0 {
		args = append(args, "--allowed-tools", strings.Join(shortNames, ","))
	}
	// Always pass the command allowlist so the server does not fall back to defaults.
	return append(args, "--allowed-commands", strings.Join(allowedCommands, "|"))
}

func toAnySlice(s []string) []any {
	out := make([]any, len(s))
	for i, v := range s {
		out[i] = v
	}
	return out
}

// readGeminiSettings reads a Gemini CLI settings file (JSON with comments).
// Returns an empty map when there is no file or it cannot be parsed.
func readGeminiSettings(path string) map[string]any {
	settings := map[string]any{}
	data, err := os.ReadFile(path)
	if err != nil {
		return settings
	}
	if err := json.Unmarshal(stripJSONComments(data), &settings); err != nil || settings == nil {
		log.Printf("[AI] Ignoring unreadable Gemini CLI settings %s: %v", path, err)
		return map[string]any{}
	}
	return settings
}

// stripJSONComments removes // and /* */ comments outside strings. Gemini CLI
// settings files may contain comments.
func stripJSONComments(data []byte) []byte {
	out := make([]byte, 0, len(data))
	inString, escaped := false, false
	for i := 0; i < len(data); i++ {
		c := data[i]
		if inString {
			out = append(out, c)
			switch {
			case escaped:
				escaped = false
			case c == '\\':
				escaped = true
			case c == '"':
				inString = false
			}
			continue
		}
		if c == '"' {
			inString = true
			out = append(out, c)
			continue
		}
		if c == '/' && i+1 < len(data) {
			if data[i+1] == '/' {
				for i < len(data) && data[i] != '\n' {
					i++
				}
				if i < len(data) {
					out = append(out, '\n')
				}
				continue
			}
			if data[i+1] == '*' {
				i += 2
				for i+1 < len(data) && !(data[i] == '*' && data[i+1] == '/') {
					i++
				}
				i++ // skip the closing '/'
				continue
			}
		}
		out = append(out, c)
	}
	return out
}

// geminiHomeDir returns the user's real Gemini CLI directory (~/.gemini, or
// $GEMINI_CLI_HOME/.gemini when the user set GEMINI_CLI_HOME).
func geminiHomeDir() string {
	home := os.Getenv("GEMINI_CLI_HOME")
	if home == "" {
		var err error
		if home, err = os.UserHomeDir(); err != nil {
			return ""
		}
	}
	dir := filepath.Join(home, ".gemini")
	if info, err := os.Stat(dir); err == nil && info.IsDir() {
		return dir
	}
	return ""
}

// copyTopLevelFiles copies regular files from src to dst (non-recursive).
func copyTopLevelFiles(src, dst string) {
	entries, err := os.ReadDir(src)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		path := filepath.Join(src, entry.Name())
		if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
			continue
		}
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		_ = os.WriteFile(filepath.Join(dst, entry.Name()), data, 0600)
	}
}

// findGeminiCLI searches for the gemini CLI binary in PATH and common locations.
func findGeminiCLI() (string, error) {
	if path, err := exec.LookPath("gemini"); err == nil {
		return path, nil
	}

	home, _ := os.UserHomeDir()
	candidates := []string{
		"/usr/local/bin/gemini",
		filepath.Join(home, ".local", "bin", "gemini"),
		filepath.Join(home, ".npm-global", "bin", "gemini"),
		filepath.Join(home, ".volta", "bin", "gemini"),
		filepath.Join(home, ".bun", "bin", "gemini"),
	}
	switch runtime.GOOS {
	case "darwin":
		candidates = append(candidates, "/opt/homebrew/bin/gemini")
	case "windows":
		if appData := os.Getenv("APPDATA"); appData != "" {
			candidates = append(candidates, filepath.Join(appData, "npm", "gemini.cmd"))
		}
	}

	for _, path := range candidates {
		if info, err := os.Stat(path); err == nil && !info.IsDir() {
			return path, nil
		}
	}
	return "", fmt.Errorf("gemini CLI binary not found in PATH or common locations")
}

// buildGeminiPrompt builds the single prompt for a stateless headless run,
// with the system prompt and conversation history embedded.
func buildGeminiPrompt(req Request) string {
	prompt := buildCodexPrompt(req)
	// The CLI runs a prompt starting with "/" as a slash command.
	if strings.HasPrefix(prompt, "/") {
		prompt = "User message: " + prompt
	}
	return prompt
}

// geminiStreamEvent is one JSONL line of `gemini --output-format stream-json`.
type geminiStreamEvent struct {
	Type string `json:"type"` // init, message, tool_use, tool_result, error, result

	// message
	Role    string `json:"role,omitempty"`
	Content string `json:"content,omitempty"`

	// tool_use / tool_result
	ToolName   string          `json:"tool_name,omitempty"`
	ToolID     string          `json:"tool_id,omitempty"`
	Parameters json.RawMessage `json:"parameters,omitempty"`
	Status     string          `json:"status,omitempty"` // tool_result and result: success | error
	Output     string          `json:"output,omitempty"`

	// tool_result and result errors
	Error *struct {
		Type    string `json:"type"`
		Message string `json:"message"`
	} `json:"error,omitempty"`

	// error
	Severity string `json:"severity,omitempty"` // warning | error
	Message  string `json:"message,omitempty"`

	// result
	Stats *geminiStats `json:"stats,omitempty"`
}

type geminiStats struct {
	TotalTokens  int `json:"total_tokens"`
	InputTokens  int `json:"input_tokens"`
	OutputTokens int `json:"output_tokens"`
	Cached       int `json:"cached"`
}

// maxToolResultLen caps tool_result content sent to the frontend.
const maxToolResultLen = 4000

// geminiStreamParser maps Gemini CLI stream-json lines to StreamEvents.
type geminiStreamParser struct {
	serverName string
	sentDone   bool
	sentError  bool
}

func (p *geminiStreamParser) parseLine(line string) StreamEvent {
	var msg geminiStreamEvent
	if err := json.Unmarshal([]byte(line), &msg); err != nil {
		return StreamEvent{}
	}

	switch msg.Type {
	case "message":
		// The CLI echoes the user prompt as a "user" message; skip it.
		if msg.Role == "assistant" && msg.Content != "" {
			return StreamEvent{Type: "text", Content: msg.Content}
		}
	case "tool_use":
		input := "{}"
		if len(msg.Parameters) > 0 && string(msg.Parameters) != "null" {
			var buf bytes.Buffer
			if err := json.Compact(&buf, msg.Parameters); err == nil {
				input = buf.String()
			}
		}
		return StreamEvent{Type: "tool_use", ToolID: msg.ToolID, ToolName: p.shortToolName(msg.ToolName), Content: input}
	case "tool_result":
		isErr := msg.Status == "error"
		content := msg.Output
		if isErr && msg.Error != nil && msg.Error.Message != "" {
			content = msg.Error.Message
		}
		if len(content) > maxToolResultLen {
			content = content[:maxToolResultLen] + "\n... (truncated)"
		}
		return StreamEvent{Type: "tool_result", ToolID: msg.ToolID, Content: content, IsError: isErr}
	case "error":
		// Warnings (e.g. loop detection) do not end the turn.
		if msg.Severity == "error" && msg.Message != "" {
			p.sentError = true
			return StreamEvent{Type: "error", Content: msg.Message}
		}
	case "result":
		if msg.Status == "error" {
			errMsg := "Gemini CLI run failed"
			if msg.Error != nil && msg.Error.Message != "" {
				errMsg = msg.Error.Message
			}
			p.sentError = true
			return StreamEvent{Type: "error", Content: errMsg}
		}
		var usage *TokenUsage
		if msg.Stats != nil && (msg.Stats.InputTokens > 0 || msg.Stats.OutputTokens > 0) {
			// input_tokens includes cached tokens; report them only once, as
			// cache reads, like the other providers.
			input := msg.Stats.InputTokens - msg.Stats.Cached
			if input < 0 {
				input = 0
			}
			usage = &TokenUsage{
				InputTokens:     input,
				OutputTokens:    msg.Stats.OutputTokens,
				CacheReadTokens: msg.Stats.Cached,
			}
		}
		p.sentDone = true
		return StreamEvent{Type: "done", Usage: usage}
	}
	return StreamEvent{}
}

// shortToolName strips the MCP server prefix the CLI adds to tool names
// ("mcp_kubikles_get_pod_logs" or "kubikles__get_pod_logs" → "get_pod_logs").
func (p *geminiStreamParser) shortToolName(name string) string {
	for _, prefix := range []string{"mcp_" + p.serverName + "_", p.serverName + "__"} {
		if strings.HasPrefix(name, prefix) {
			return strings.TrimPrefix(name, prefix)
		}
	}
	return name
}

// limitedWriter keeps the first max bytes written to it.
type limitedWriter struct {
	buf *bytes.Buffer
	max int
}

func (w *limitedWriter) Write(p []byte) (int, error) {
	if room := w.max - w.buf.Len(); room > 0 {
		if len(p) > room {
			w.buf.Write(p[:room])
		} else {
			w.buf.Write(p)
		}
	}
	return len(p), nil
}

// lastLines returns the last n lines of s.
func lastLines(s string, n int) string {
	lines := strings.Split(s, "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}

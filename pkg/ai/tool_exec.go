package ai

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"unicode/utf8"

	"kubikles/pkg/k8s"
	"kubikles/pkg/tools"
)

// Vendor-neutral parts of the in-process tool loop, shared by every API provider
// (Anthropic Messages API, OpenAI Chat Completions). Providers convert their
// SDK- or wire-specific tool call types to toolCall and back.

// maxToolLoops is the safety limit on model round trips per user turn, which
// prevents endless tool loops.
const maxToolLoops = 25

// toolResultTruncateLimit caps the tool result text forwarded to the UI.
const toolResultTruncateLimit = 2000

// toolCall is one tool invocation requested by the model.
type toolCall struct {
	ID    string
	Name  string
	Input json.RawMessage
}

// toolCallResult is the outcome of executing one toolCall.
type toolCallResult struct {
	Call    toolCall
	Content string
	IsError bool
}

// makeAllowSet builds a set of short tool names from fully-qualified names.
// e.g. "mcp__kubikles__get_pod_logs" → "get_pod_logs"
func makeAllowSet(allowedTools []string) map[string]bool {
	cfg := GetConfig()
	set := make(map[string]bool, len(allowedTools))
	for _, t := range allowedTools {
		if strings.HasPrefix(t, cfg.MCPPrefix) {
			set[strings.TrimPrefix(t, cfg.MCPPrefix)] = true
		} else {
			// Also allow bare tool names (from direct API usage)
			set[t] = true
		}
	}
	return set
}

// allowedToolDefs returns the tool definitions named in allowedTools, in
// tools.AllToolDefs order. Tools outside the allow set are never sent to a model.
func allowedToolDefs(allowedTools []string) []tools.ToolDef {
	allowed := makeAllowSet(allowedTools)
	var defs []tools.ToolDef
	for _, td := range tools.AllToolDefs() {
		if allowed[td.Name] {
			defs = append(defs, td)
		}
	}
	return defs
}

// setAllowedCommands configures the command allowlist for the run_command tool.
func setAllowedCommands(allowedCommands []string) {
	// Set AllowedCommandPrefixes so run_command uses the configured allowlist.
	// Same pattern as the MCP server.
	tools.AllowedCommandPrefixes = allowedCommands
}

// compactJSON removes insignificant whitespace from a JSON payload for a compact
// single-line representation. Returns the raw string if compaction fails.
func compactJSON(raw []byte) string {
	var buf bytes.Buffer
	if err := json.Compact(&buf, raw); err != nil {
		return string(raw)
	}
	return buf.String()
}

// truncateForUI shortens s to at most max bytes, appending a marker when cut.
// The cut is backed up to a UTF-8 rune boundary so a multibyte character is
// never split (which would render as a replacement glyph in the UI).
func truncateForUI(s string, max int) string {
	if len(s) <= max {
		return s
	}
	cut := max
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + "… [truncated]"
}

// emitToolUses surfaces each tool call to the frontend before it is executed.
func emitToolUses(calls []toolCall, onChunk func(StreamEvent)) {
	for _, c := range calls {
		onChunk(StreamEvent{Type: "tool_use", ToolID: c.ID, ToolName: c.Name, Content: compactJSON(c.Input)})
	}
}

// executeToolCalls executes each tool call with tools.CallTool and returns one
// result per call, in order. A call to a tool outside allowedTools is rejected
// without running it: models (or compatible vendors) can name tools they were
// not offered. onEvent (may be nil) receives a tool_result StreamEvent per tool
// right after execution.
func executeToolCalls(k8sClient *k8s.Client, calls []toolCall, allowedTools []string, onEvent func(StreamEvent)) []toolCallResult {
	allowed := makeAllowSet(allowedTools)
	results := make([]toolCallResult, 0, len(calls))
	add := func(c toolCall, content string, isError bool) {
		results = append(results, toolCallResult{Call: c, Content: content, IsError: isError})
		if onEvent != nil {
			onEvent(StreamEvent{
				Type:     "tool_result",
				ToolID:   c.ID,
				ToolName: c.Name,
				Content:  truncateForUI(content, toolResultTruncateLimit),
				IsError:  isError,
			})
		}
	}

	for _, c := range calls {
		if !allowed[c.Name] {
			log.Printf("[AI] Rejected tool call outside the allowlist: %s", c.Name)
			add(c, fmt.Sprintf("tool %q is not allowed", c.Name), true)
			continue
		}
		if k8sClient == nil {
			add(c, "Kubernetes client not initialized — cannot execute tools", true)
			continue
		}
		var args map[string]interface{}
		if err := json.Unmarshal(c.Input, &args); err != nil {
			log.Printf("[AI] Failed to parse tool input for %s: %v", c.Name, err)
			add(c, fmt.Sprintf("error parsing tool input: %v", err), true)
			continue
		}
		log.Printf("[AI] Executing tool: %s args=%v", c.Name, args)
		result, isError := tools.CallTool(k8sClient, c.Name, args)
		add(c, result, isError)
	}
	return results
}

// pricedCost computes an estimated USD cost from token counts. It also populates
// the per-component cost fields on usage; the components sum to the returned total.
func pricedCost(usage *TokenUsage, pricing modelPricing) float64 {
	usage.InputCostUSD = float64(usage.InputTokens) * pricing.InputPerMillion / 1_000_000
	usage.OutputCostUSD = float64(usage.OutputTokens) * pricing.OutputPerMillion / 1_000_000
	usage.CacheReadCostUSD = float64(usage.CacheReadTokens) * pricing.CacheReadPerMillion / 1_000_000
	usage.CacheWriteCostUSD = float64(usage.CacheCreationTokens) * pricing.CacheWritePerMillion / 1_000_000
	return usage.InputCostUSD + usage.OutputCostUSD + usage.CacheReadCostUSD + usage.CacheWriteCostUSD
}

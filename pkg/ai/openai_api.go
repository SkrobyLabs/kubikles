package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"sort"
	"strings"

	"kubikles/pkg/k8s"
)

// OpenAIDefaultBaseURL is the base URL of the OpenAI API.
const OpenAIDefaultBaseURL = "https://api.openai.com/v1"

// OpenAIAPIProvider implements Provider using the OpenAI Chat Completions API
// with the in-process tool loop.
type OpenAIAPIProvider struct {
	k8sClient *k8s.Client
	baseURL   string
}

// NewOpenAIAPIProvider creates a new OpenAI API provider.
func NewOpenAIAPIProvider(k8sClient *k8s.Client) *OpenAIAPIProvider {
	return &OpenAIAPIProvider{k8sClient: k8sClient, baseURL: OpenAIDefaultBaseURL}
}

func (p *OpenAIAPIProvider) Name() string {
	return "OpenAI API"
}

func (p *OpenAIAPIProvider) IsAvailable() (bool, string) {
	status, _ := GetAPIKeyStatus(VendorOpenAI)
	switch status {
	case APIKeyStatusEnv:
		return true, "API key set via OPENAI_API_KEY environment variable"
	case APIKeyStatusConfigured:
		return true, "API key configured"
	default:
		return false, "API key not configured. Set OPENAI_API_KEY or configure in Settings → AI."
	}
}

// SupportsSession returns false — the API is stateless.
func (p *OpenAIAPIProvider) SupportsSession() bool {
	return false
}

// Capabilities returns the provider's capabilities.
func (p *OpenAIAPIProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		SupportsStreaming: true,
		SupportsSessions:  false,
		SupportedTools:    nil, // all tools supported
		MaxContextLength:  400000,
	}
}

// StartSession is not supported by the API provider.
func (p *OpenAIAPIProvider) StartSession(_, _, _, _ string, _, _ []string, _ func(StreamEvent)) (Session, error) {
	return nil, fmt.Errorf("openAI API does not support persistent sessions")
}

// SendMessage implements the Provider interface with a streaming tool-use loop.
func (p *OpenAIAPIProvider) SendMessage(ctx context.Context, req Request, onChunk func(StreamEvent)) error {
	apiKey, _ := ResolveAPIKey(VendorOpenAI)
	if apiKey == "" {
		return fmt.Errorf("openAI API key not configured")
	}
	client := newOpenAIClient(p.baseURL, apiKey)
	return runOpenAIToolLoop(ctx, client, p.k8sClient, req, req.Model, "openAI API", lookupOpenAIPricing, onChunk)
}

// --- Chat Completions client ---

// openAIClient is a minimal streaming client for the OpenAI Chat Completions API.
// The base URL is a parameter so OpenAI-compatible vendors can reuse it.
type openAIClient struct {
	baseURL    string
	apiKey     string
	httpClient *http.Client
}

func newOpenAIClient(baseURL, apiKey string) *openAIClient {
	return &openAIClient{
		baseURL:    strings.TrimRight(baseURL, "/"),
		apiKey:     apiKey,
		httpClient: http.DefaultClient,
	}
}

// openAIMessage is one message in the Chat Completions messages array.
type openAIMessage struct {
	Role       string           `json:"role"`
	Content    *string          `json:"content"`
	ToolCalls  []openAIToolCall `json:"tool_calls,omitempty"`
	ToolCallID string           `json:"tool_call_id,omitempty"`
}

type openAIToolCall struct {
	ID       string             `json:"id"`
	Type     string             `json:"type"`
	Function openAIFunctionCall `json:"function"`
}

type openAIFunctionCall struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type openAITool struct {
	Type     string            `json:"type"`
	Function openAIFunctionDef `json:"function"`
}

type openAIFunctionDef struct {
	Name        string      `json:"name"`
	Description string      `json:"description,omitempty"`
	Parameters  interface{} `json:"parameters"`
}

type openAIChatRequest struct {
	Model         string              `json:"model"`
	Messages      []openAIMessage     `json:"messages"`
	Tools         []openAITool        `json:"tools,omitempty"`
	Stream        bool                `json:"stream"`
	StreamOptions *openAIStreamOption `json:"stream_options,omitempty"`
}

type openAIStreamOption struct {
	IncludeUsage bool `json:"include_usage"`
}

type openAIUsage struct {
	PromptTokens        int `json:"prompt_tokens"`
	CompletionTokens    int `json:"completion_tokens"`
	PromptTokensDetails *struct {
		CachedTokens int `json:"cached_tokens"`
	} `json:"prompt_tokens_details,omitempty"`
	// PromptCacheHitTokens is DeepSeek's count of cached prompt tokens; it
	// reports this instead of prompt_tokens_details.
	PromptCacheHitTokens int `json:"prompt_cache_hit_tokens,omitempty"`
}

type openAIChunk struct {
	Choices []struct {
		Delta struct {
			Content   string `json:"content"`
			ToolCalls []struct {
				Index    int    `json:"index"`
				ID       string `json:"id"`
				Function struct {
					Name      string `json:"name"`
					Arguments string `json:"arguments"`
				} `json:"function"`
			} `json:"tool_calls"`
		} `json:"delta"`
	} `json:"choices"`
	Usage *openAIUsage     `json:"usage"`
	Error *openAIErrorBody `json:"error"`
}

type openAIErrorBody struct {
	Message string `json:"message"`
	Type    string `json:"type"`
	Code    any    `json:"code"`
}

// openAITurn is the accumulated result of one streamed completion.
type openAITurn struct {
	Text      string
	ToolCalls []openAIToolCall
	Usage     *openAIUsage
}

// streamChat sends one streaming Chat Completions request. Text deltas go to
// onText as they arrive; tool call fragments are accumulated by index.
func (c *openAIClient) streamChat(ctx context.Context, body openAIChatRequest, onText func(string)) (*openAITurn, error) {
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, fmt.Errorf("encode request: %w", err)
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/chat/completions", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Authorization", "Bearer "+c.apiKey)
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream")

	resp, err := c.httpClient.Do(httpReq)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		var e struct {
			Error *openAIErrorBody `json:"error"`
		}
		if json.Unmarshal(data, &e) == nil && e.Error != nil && e.Error.Message != "" {
			return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, e.Error.Message)
		}
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(data)))
	}

	turn := &openAITurn{}
	var text strings.Builder
	calls := map[int]*openAIToolCall{}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
	sawDone := false
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data:") {
			continue // blank separators, comments, event: lines
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			sawDone = true
			break
		}
		var chunk openAIChunk
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			return nil, fmt.Errorf("decode stream chunk: %w", err)
		}
		if chunk.Error != nil {
			return nil, fmt.Errorf("%s", chunk.Error.Message)
		}
		if chunk.Usage != nil {
			turn.Usage = chunk.Usage
		}
		for _, choice := range chunk.Choices {
			if choice.Delta.Content != "" {
				text.WriteString(choice.Delta.Content)
				onText(choice.Delta.Content)
			}
			for _, tc := range choice.Delta.ToolCalls {
				acc, ok := calls[tc.Index]
				if !ok {
					acc = &openAIToolCall{Type: "function"}
					calls[tc.Index] = acc
				}
				if tc.ID != "" {
					acc.ID = tc.ID
				}
				acc.Function.Name += tc.Function.Name
				acc.Function.Arguments += tc.Function.Arguments
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	if !sawDone {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("stream ended before completion")
	}

	turn.Text = text.String()
	indexes := make([]int, 0, len(calls))
	for i := range calls {
		indexes = append(indexes, i)
	}
	sort.Ints(indexes)
	for _, i := range indexes {
		turn.ToolCalls = append(turn.ToolCalls, *calls[i])
	}
	return turn, nil
}

// --- tool loop ---

// runOpenAIToolLoop runs the streaming Chat Completions tool-use loop on a
// configured client. It is shared by providers that speak the OpenAI Chat
// Completions API; they differ in base URL, API key and pricing. pricing returns
// false for models without a known price, in which case no cost is reported.
func runOpenAIToolLoop(ctx context.Context, client *openAIClient, k8sClient *k8s.Client, req Request, model, errLabel string, pricing func(model string) (modelPricing, bool), onChunk func(StreamEvent)) error {
	// Configure command allowlist before executing any tools
	setAllowedCommands(req.AllowedCommands)

	messages := buildOpenAIMessages(req)
	toolDefs := buildOpenAITools(req.AllowedTools)

	var totalUsage TokenUsage
	finish := func() {
		if p, ok := pricing(model); ok {
			totalUsage.CostUSD = pricedCost(&totalUsage, p)
		}
		onChunk(StreamEvent{Type: "done", Usage: &totalUsage})
	}

	for i := 0; i < maxToolLoops; i++ {
		if err := ctx.Err(); err != nil {
			return err
		}

		body := openAIChatRequest{
			Model:         model,
			Messages:      messages,
			Tools:         toolDefs,
			Stream:        true,
			StreamOptions: &openAIStreamOption{IncludeUsage: true},
		}
		turn, err := client.streamChat(ctx, body, func(delta string) {
			onChunk(StreamEvent{Type: "text", Content: delta})
		})
		if err != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return ctxErr
			}
			return fmt.Errorf("%s stream error: %w", errLabel, err)
		}
		accumulateOpenAIUsage(&totalUsage, turn.Usage)

		if len(turn.ToolCalls) == 0 {
			finish()
			return nil
		}

		log.Printf("[AI] Tool loop iteration %d: %d tool call(s)", i+1, len(turn.ToolCalls))

		// Stop before executing tools if the request was cancelled mid-turn
		if err := ctx.Err(); err != nil {
			return err
		}

		calls := make([]toolCall, len(turn.ToolCalls))
		for j, tc := range turn.ToolCalls {
			args := tc.Function.Arguments
			if strings.TrimSpace(args) == "" {
				args = "{}"
			}
			calls[j] = toolCall{ID: tc.ID, Name: tc.Function.Name, Input: json.RawMessage(args)}
		}
		emitToolUses(calls, onChunk)

		assistant := openAIMessage{Role: "assistant", ToolCalls: turn.ToolCalls}
		if turn.Text != "" {
			assistant.Content = strPtr(turn.Text)
		}
		messages = append(messages, assistant)
		for _, r := range executeToolCalls(k8sClient, calls, req.AllowedTools, onChunk) {
			content := r.Content
			if r.IsError {
				// Chat Completions has no error flag on tool messages.
				content = "Error: " + content
			}
			messages = append(messages, openAIMessage{Role: "tool", ToolCallID: r.Call.ID, Content: strPtr(content)})
		}
	}

	// Safety: exceeded max tool loops
	onChunk(StreamEvent{Type: "error", Content: "exceeded maximum tool use iterations"})
	finish()
	return nil
}

func strPtr(s string) *string { return &s }

// buildOpenAIMessages builds the messages array from the system prompt,
// conversation history and the new user message.
func buildOpenAIMessages(req Request) []openAIMessage {
	var messages []openAIMessage
	if req.SystemPrompt != "" {
		messages = append(messages, openAIMessage{Role: "system", Content: strPtr(req.SystemPrompt)})
	}
	for _, msg := range req.History {
		switch msg.Role {
		case "user", "assistant":
			messages = append(messages, openAIMessage{Role: msg.Role, Content: strPtr(msg.Content)})
		}
	}
	return append(messages, openAIMessage{Role: "user", Content: strPtr(req.Message)})
}

// buildOpenAITools converts the allowed ToolDefs into Chat Completions function tools.
func buildOpenAITools(allowedTools []string) []openAITool {
	var out []openAITool
	for _, td := range allowedToolDefs(allowedTools) {
		params := td.InputSchema
		if schema, ok := td.InputSchema.(map[string]interface{}); ok {
			if _, has := schema["properties"]; !has {
				copied := make(map[string]interface{}, len(schema)+1)
				for k, v := range schema {
					copied[k] = v
				}
				copied["properties"] = map[string]interface{}{}
				params = copied
			}
		}
		out = append(out, openAITool{
			Type:     "function",
			Function: openAIFunctionDef{Name: td.Name, Description: td.Description, Parameters: params},
		})
	}
	return out
}

// accumulateOpenAIUsage adds one completion's usage to the running total.
// prompt_tokens includes cached tokens (prompt_tokens_details.cached_tokens, or
// prompt_cache_hit_tokens from DeepSeek); they are split out so InputTokens
// counts only uncached input, matching the Anthropic providers.
func accumulateOpenAIUsage(total *TokenUsage, u *openAIUsage) {
	if u == nil {
		return
	}
	cached := u.PromptCacheHitTokens
	if u.PromptTokensDetails != nil {
		cached = u.PromptTokensDetails.CachedTokens
	}
	total.InputTokens += u.PromptTokens - cached
	total.CacheReadTokens += cached
	total.OutputTokens += u.CompletionTokens
}

// openAIPricingTable maps OpenAI model IDs to pricing (USD per million tokens).
// Only models with a confirmed list price are included; other models report
// token usage without a cost. OpenAI does not charge for cache writes.
var openAIPricingTable = map[string]modelPricing{
	"gpt-5":        {InputPerMillion: 1.25, OutputPerMillion: 10.0, CacheReadPerMillion: 0.125},
	"gpt-5-mini":   {InputPerMillion: 0.25, OutputPerMillion: 2.0, CacheReadPerMillion: 0.025},
	"gpt-5-nano":   {InputPerMillion: 0.05, OutputPerMillion: 0.40, CacheReadPerMillion: 0.005},
	"gpt-4.1":      {InputPerMillion: 2.0, OutputPerMillion: 8.0, CacheReadPerMillion: 0.50},
	"gpt-4.1-mini": {InputPerMillion: 0.40, OutputPerMillion: 1.60, CacheReadPerMillion: 0.10},
	"gpt-4.1-nano": {InputPerMillion: 0.10, OutputPerMillion: 0.40, CacheReadPerMillion: 0.025},
	"gpt-4o":       {InputPerMillion: 2.50, OutputPerMillion: 10.0, CacheReadPerMillion: 1.25},
	"gpt-4o-mini":  {InputPerMillion: 0.15, OutputPerMillion: 0.60, CacheReadPerMillion: 0.075},
}

// openAISnapshotSuffix matches a dated snapshot suffix such as "-2025-08-07".
var openAISnapshotSuffix = regexp.MustCompile(`-\d{4}-\d{2}-\d{2}$`)

// lookupOpenAIPricing returns the price of an OpenAI model. Dated snapshots are
// priced like their base model. Matching is exact so "gpt-5" does not price
// "gpt-5.5".
func lookupOpenAIPricing(model string) (modelPricing, bool) {
	model = openAISnapshotSuffix.ReplaceAllString(strings.ToLower(model), "")
	p, ok := openAIPricingTable[model]
	return p, ok
}

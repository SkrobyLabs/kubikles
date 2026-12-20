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
	"net/url"
	"strings"

	"kubikles/pkg/k8s"
)

// GeminiDefaultBaseURL is the base URL of the Gemini API (Google AI Studio keys).
const GeminiDefaultBaseURL = "https://generativelanguage.googleapis.com/v1beta"

// GeminiAPIProvider implements Provider using the Gemini API
// (streamGenerateContent) with the in-process tool loop.
type GeminiAPIProvider struct {
	k8sClient *k8s.Client
	baseURL   string
}

// NewGeminiAPIProvider creates a new Gemini API provider.
func NewGeminiAPIProvider(k8sClient *k8s.Client) *GeminiAPIProvider {
	return &GeminiAPIProvider{k8sClient: k8sClient, baseURL: GeminiDefaultBaseURL}
}

func (p *GeminiAPIProvider) Name() string {
	return "Gemini API"
}

func (p *GeminiAPIProvider) IsAvailable() (bool, string) {
	status, _ := GetAPIKeyStatus(VendorGemini)
	switch status {
	case APIKeyStatusEnv:
		return true, "API key set via GEMINI_API_KEY environment variable"
	case APIKeyStatusConfigured:
		return true, "API key configured"
	default:
		return false, "API key not configured. Set GEMINI_API_KEY or configure in Settings → AI."
	}
}

// SupportsSession returns false — the API is stateless.
func (p *GeminiAPIProvider) SupportsSession() bool {
	return false
}

// Capabilities returns the provider's capabilities.
func (p *GeminiAPIProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		SupportsStreaming: true,
		SupportsSessions:  false,
		SupportedTools:    nil, // all tools supported
		MaxContextLength:  1048576,
	}
}

// StartSession is not supported by the API provider.
func (p *GeminiAPIProvider) StartSession(_, _, _, _ string, _, _ []string, _ func(StreamEvent)) (Session, error) {
	return nil, fmt.Errorf("gemini API does not support persistent sessions")
}

// SendMessage implements the Provider interface with a streaming tool-use loop.
func (p *GeminiAPIProvider) SendMessage(ctx context.Context, req Request, onChunk func(StreamEvent)) error {
	apiKey, _ := ResolveAPIKey(VendorGemini)
	if apiKey == "" {
		return fmt.Errorf("gemini API key not configured")
	}
	client := newGeminiClient(p.baseURL, geminiAPIKeyAuth(apiKey))
	return runGeminiToolLoop(ctx, client, p.k8sClient, req, req.Model, "gemini API", onChunk)
}

// --- generateContent client ---

// geminiClient is a minimal streaming client for the generateContent API.
//
// The Gemini API and Vertex AI serve the same request and response format under
// different base URLs and authentication:
//   - Gemini API: https://generativelanguage.googleapis.com/v1beta, x-goog-api-key header.
//   - Vertex AI:  https://{region}-aiplatform.googleapis.com/v1/projects/{project}/locations/{region}/publishers/google,
//     OAuth bearer token.
//
// Both append /models/{model}:streamGenerateContent, so a Vertex provider only
// needs to pass its base URL and an authorize function.
type geminiClient struct {
	baseURL    string
	authorize  func(*http.Request) error
	httpClient *http.Client
}

func newGeminiClient(baseURL string, authorize func(*http.Request) error) *geminiClient {
	return &geminiClient{
		baseURL:    strings.TrimRight(baseURL, "/"),
		authorize:  authorize,
		httpClient: http.DefaultClient,
	}
}

// geminiAPIKeyAuth authenticates Gemini API requests with an API key. The key
// goes in a header rather than the URL so it never shows up in logged URLs.
func geminiAPIKeyAuth(apiKey string) func(*http.Request) error {
	return func(r *http.Request) error {
		r.Header.Set("x-goog-api-key", apiKey)
		return nil
	}
}

type geminiContent struct {
	Role  string       `json:"role,omitempty"`
	Parts []geminiPart `json:"parts"`
}

// geminiPart is one part of a content. Exactly one of Text, FunctionCall or
// FunctionResponse is set. ThoughtSignature must be sent back unchanged with
// the part it arrived on, or thinking models reject the follow-up request.
type geminiPart struct {
	Text             string                  `json:"text,omitempty"`
	Thought          bool                    `json:"thought,omitempty"`
	FunctionCall     *geminiFunctionCall     `json:"functionCall,omitempty"`
	FunctionResponse *geminiFunctionResponse `json:"functionResponse,omitempty"`
	ThoughtSignature string                  `json:"thoughtSignature,omitempty"`
}

type geminiFunctionCall struct {
	ID   string          `json:"id,omitempty"`
	Name string          `json:"name"`
	Args json.RawMessage `json:"args,omitempty"`
}

type geminiFunctionResponse struct {
	ID       string                 `json:"id,omitempty"`
	Name     string                 `json:"name"`
	Response map[string]interface{} `json:"response"`
}

type geminiTool struct {
	FunctionDeclarations []geminiFunctionDecl `json:"functionDeclarations"`
}

type geminiFunctionDecl struct {
	Name        string      `json:"name"`
	Description string      `json:"description,omitempty"`
	Parameters  interface{} `json:"parameters,omitempty"`
}

type geminiRequest struct {
	Contents          []geminiContent `json:"contents"`
	SystemInstruction *geminiContent  `json:"systemInstruction,omitempty"`
	Tools             []geminiTool    `json:"tools,omitempty"`
}

type geminiUsage struct {
	PromptTokenCount        int `json:"promptTokenCount"`
	CandidatesTokenCount    int `json:"candidatesTokenCount"`
	CachedContentTokenCount int `json:"cachedContentTokenCount"`
	ThoughtsTokenCount      int `json:"thoughtsTokenCount"`
}

type geminiErrorBody struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Status  string `json:"status"`
}

type geminiChunk struct {
	Candidates []struct {
		Content      *geminiContent `json:"content"`
		FinishReason string         `json:"finishReason"`
	} `json:"candidates"`
	PromptFeedback *struct {
		BlockReason string `json:"blockReason"`
	} `json:"promptFeedback"`
	UsageMetadata *geminiUsage     `json:"usageMetadata"`
	Error         *geminiErrorBody `json:"error"`
}

// geminiTurn is the accumulated result of one streamed generateContent call.
type geminiTurn struct {
	Text         string
	Parts        []geminiPart // model parts to replay in the next request
	Calls        []geminiFunctionCall
	FinishReason string
	Usage        *geminiUsage
}

// streamGenerate sends one streamGenerateContent request. Text deltas go to
// onText as they arrive; function calls arrive whole (they are not split
// across chunks).
func (c *geminiClient) streamGenerate(ctx context.Context, model string, body geminiRequest, onText func(string)) (*geminiTurn, error) {
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, fmt.Errorf("encode request: %w", err)
	}
	endpoint := c.baseURL + "/models/" + url.PathEscape(model) + ":streamGenerateContent?alt=sse"
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream")
	if c.authorize != nil {
		if err := c.authorize(httpReq); err != nil {
			return nil, err
		}
	}

	resp, err := c.httpClient.Do(httpReq)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		if msg := geminiErrorMessage(data); msg != "" {
			return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, msg)
		}
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(data)))
	}

	turn := &geminiTurn{}
	var text strings.Builder
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data:") {
			continue // blank separators, comments, event: lines
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" {
			continue
		}
		var chunk geminiChunk
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			return nil, fmt.Errorf("decode stream chunk: %w", err)
		}
		if chunk.Error != nil {
			return nil, fmt.Errorf("%s", chunk.Error.Message)
		}
		if chunk.PromptFeedback != nil && chunk.PromptFeedback.BlockReason != "" {
			return nil, fmt.Errorf("prompt blocked: %s", chunk.PromptFeedback.BlockReason)
		}
		// usageMetadata is cumulative for the call; the last one wins.
		if chunk.UsageMetadata != nil {
			turn.Usage = chunk.UsageMetadata
		}
		if len(chunk.Candidates) == 0 {
			continue
		}
		cand := chunk.Candidates[0]
		if cand.FinishReason != "" {
			turn.FinishReason = cand.FinishReason
		}
		if cand.Content == nil {
			continue
		}
		for _, part := range cand.Content.Parts {
			switch {
			case part.FunctionCall != nil:
				turn.Calls = append(turn.Calls, *part.FunctionCall)
				turn.Parts = append(turn.Parts, part)
			case part.Thought:
				// Thought summaries are not part of the answer; keep them only
				// for their signature.
				if part.ThoughtSignature != "" {
					turn.Parts = append(turn.Parts, part)
				}
			case part.Text != "":
				text.WriteString(part.Text)
				onText(part.Text)
				turn.Parts = appendGeminiText(turn.Parts, part)
			case part.ThoughtSignature != "":
				turn.Parts = append(turn.Parts, part)
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	turn.Text = text.String()
	return turn, nil
}

// appendGeminiText merges streamed text deltas into one part so the replayed
// history stays compact. A part carrying a signature starts a new part, so
// the signature stays attached to the text it arrived with.
func appendGeminiText(parts []geminiPart, part geminiPart) []geminiPart {
	if n := len(parts); n > 0 && part.ThoughtSignature == "" {
		last := &parts[n-1]
		if last.FunctionCall == nil && !last.Thought && last.Text != "" {
			last.Text += part.Text
			return parts
		}
	}
	return append(parts, part)
}

// geminiErrorMessage extracts the message from a Google API error body. Error
// responses are an object, or (for streaming calls) an array of objects.
func geminiErrorMessage(data []byte) string {
	type errEnvelope struct {
		Error *geminiErrorBody `json:"error"`
	}
	var single errEnvelope
	if json.Unmarshal(data, &single) == nil && single.Error != nil {
		return single.Error.Message
	}
	var list []errEnvelope
	if json.Unmarshal(data, &list) == nil && len(list) > 0 && list[0].Error != nil {
		return list[0].Error.Message
	}
	return ""
}

// --- tool loop ---

// geminiStopReasons are finish reasons that end a turn normally.
var geminiStopReasons = map[string]bool{"": true, "STOP": true, "MAX_TOKENS": true}

// runGeminiToolLoop runs the streaming generateContent tool-use loop on a
// configured client. It is shared by providers that speak the generateContent
// API (Gemini API and Vertex AI); they differ in base URL and authentication.
func runGeminiToolLoop(ctx context.Context, client *geminiClient, k8sClient *k8s.Client, req Request, model, errLabel string, onChunk func(StreamEvent)) error { //nolint:unparam // errLabel varies once the Vertex provider reuses the loop
	// Configure command allowlist before executing any tools
	setAllowedCommands(req.AllowedCommands)

	contents := buildGeminiContents(req)
	var systemInstruction *geminiContent
	if req.SystemPrompt != "" {
		systemInstruction = &geminiContent{Parts: []geminiPart{{Text: req.SystemPrompt}}}
	}
	var toolDefs []geminiTool
	if decls := buildGeminiFunctionDecls(req.AllowedTools); len(decls) > 0 {
		toolDefs = []geminiTool{{FunctionDeclarations: decls}}
	}

	var totalUsage TokenUsage
	finish := func() {
		if p, ok := lookupGeminiPricing(model); ok {
			totalUsage.CostUSD = pricedCost(&totalUsage, p)
		}
		onChunk(StreamEvent{Type: "done", Usage: &totalUsage})
	}

	callSeq := 0
	for i := 0; i < maxToolLoops; i++ {
		if err := ctx.Err(); err != nil {
			return err
		}

		body := geminiRequest{Contents: contents, SystemInstruction: systemInstruction, Tools: toolDefs}
		turn, err := client.streamGenerate(ctx, model, body, func(delta string) {
			onChunk(StreamEvent{Type: "text", Content: delta})
		})
		if err != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return ctxErr
			}
			return fmt.Errorf("%s stream error: %w", errLabel, err)
		}
		accumulateGeminiUsage(&totalUsage, turn.Usage)

		if len(turn.Calls) == 0 {
			if !geminiStopReasons[turn.FinishReason] && turn.Text == "" {
				return fmt.Errorf("%s returned no answer (finish reason %s)", errLabel, turn.FinishReason)
			}
			finish()
			return nil
		}

		log.Printf("[AI] Tool loop iteration %d: %d tool call(s)", i+1, len(turn.Calls))

		// Stop before executing tools if the request was cancelled mid-turn
		if err := ctx.Err(); err != nil {
			return err
		}

		// The API does not always assign call IDs; the UI needs one per call
		// to pair tool_use with tool_result.
		calls := make([]toolCall, len(turn.Calls))
		for j, fc := range turn.Calls {
			id := fc.ID
			if id == "" {
				callSeq++
				id = fmt.Sprintf("gemini_call_%d", callSeq)
			}
			args := json.RawMessage(fc.Args)
			if len(bytes.TrimSpace(args)) == 0 || string(bytes.TrimSpace(args)) == "null" {
				args = json.RawMessage("{}")
			}
			calls[j] = toolCall{ID: id, Name: fc.Name, Input: args}
		}
		emitToolUses(calls, onChunk)

		contents = append(contents, geminiContent{Role: "model", Parts: turn.Parts})
		results := executeToolCalls(k8sClient, calls, req.AllowedTools, onChunk)
		responseParts := make([]geminiPart, len(results))
		for j, r := range results {
			key := "output"
			if r.IsError {
				key = "error"
			}
			responseParts[j] = geminiPart{FunctionResponse: &geminiFunctionResponse{
				ID:       turn.Calls[j].ID, // echo the model's ID only when it sent one
				Name:     r.Call.Name,
				Response: map[string]interface{}{key: r.Content},
			}}
		}
		contents = append(contents, geminiContent{Role: "user", Parts: responseParts})
	}

	// Safety: exceeded max tool loops
	onChunk(StreamEvent{Type: "error", Content: "exceeded maximum tool use iterations"})
	finish()
	return nil
}

// buildGeminiContents builds the contents array from the conversation history
// and the new user message. Gemini names the assistant role "model".
func buildGeminiContents(req Request) []geminiContent {
	var contents []geminiContent
	for _, msg := range req.History {
		if msg.Content == "" {
			continue
		}
		switch msg.Role {
		case "user":
			contents = append(contents, geminiContent{Role: "user", Parts: []geminiPart{{Text: msg.Content}}})
		case "assistant":
			contents = append(contents, geminiContent{Role: "model", Parts: []geminiPart{{Text: msg.Content}}})
		}
	}
	return append(contents, geminiContent{Role: "user", Parts: []geminiPart{{Text: req.Message}}})
}

// buildGeminiFunctionDecls converts the allowed ToolDefs into function
// declarations. Gemini rejects an object schema with no properties, so tools
// without parameters are declared without a schema.
func buildGeminiFunctionDecls(allowedTools []string) []geminiFunctionDecl {
	var out []geminiFunctionDecl
	for _, td := range allowedToolDefs(allowedTools) {
		decl := geminiFunctionDecl{Name: td.Name, Description: td.Description}
		if schema, ok := td.InputSchema.(map[string]interface{}); ok {
			if props, ok := schema["properties"].(map[string]interface{}); ok && len(props) > 0 {
				decl.Parameters = schema
			}
		} else if td.InputSchema != nil {
			decl.Parameters = td.InputSchema
		}
		out = append(out, decl)
	}
	return out
}

// accumulateGeminiUsage adds one call's usage to the running total.
// promptTokenCount includes cached tokens; they are split out so InputTokens
// counts only uncached input, matching the other providers. Thinking tokens
// are billed as output.
func accumulateGeminiUsage(total *TokenUsage, u *geminiUsage) {
	if u == nil {
		return
	}
	total.InputTokens += u.PromptTokenCount - u.CachedContentTokenCount
	total.CacheReadTokens += u.CachedContentTokenCount
	total.OutputTokens += u.CandidatesTokenCount + u.ThoughtsTokenCount
}

// geminiPricingTable maps Gemini model IDs to pricing (USD per million tokens,
// prompts up to 200k tokens). Only models with a confirmed list price are
// included; other models, including the -latest aliases whose target changes,
// report token usage without a cost.
var geminiPricingTable = map[string]modelPricing{
	"gemini-2.5-pro":        {InputPerMillion: 1.25, OutputPerMillion: 10.0, CacheReadPerMillion: 0.125},
	"gemini-2.5-flash":      {InputPerMillion: 0.30, OutputPerMillion: 2.50, CacheReadPerMillion: 0.03},
	"gemini-2.5-flash-lite": {InputPerMillion: 0.10, OutputPerMillion: 0.40, CacheReadPerMillion: 0.01},
}

// lookupGeminiPricing returns the price of a Gemini model. Matching is exact so
// "gemini-2.5-flash" does not price "gemini-2.5-flash-image".
func lookupGeminiPricing(model string) (modelPricing, bool) {
	model = strings.TrimPrefix(strings.ToLower(model), "models/")
	p, ok := geminiPricingTable[model]
	return p, ok
}

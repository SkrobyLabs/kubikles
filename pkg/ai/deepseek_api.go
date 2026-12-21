package ai

import (
	"context"
	"fmt"
	"strings"

	"kubikles/pkg/k8s"
)

// DeepSeekDefaultBaseURL is the base URL of the DeepSeek API, which speaks the
// OpenAI Chat Completions protocol.
const DeepSeekDefaultBaseURL = "https://api.deepseek.com"

// deepSeekNoToolModels lists DeepSeek models that are sent no tools. The
// reasoner model needs its reasoning content echoed back between tool calls,
// which the shared Chat Completions loop does not do, so it answers without tools.
var deepSeekNoToolModels = map[string]bool{
	"deepseek-reasoner": true,
}

// deepSeekSupportsTools reports whether tools are sent to a DeepSeek model.
func deepSeekSupportsTools(model string) bool {
	return !deepSeekNoToolModels[strings.ToLower(strings.TrimSpace(model))]
}

// DeepSeekAPIProvider implements Provider using the DeepSeek API through the
// OpenAI-compatible client and the in-process tool loop.
type DeepSeekAPIProvider struct {
	k8sClient *k8s.Client
	baseURL   string
}

// NewDeepSeekAPIProvider creates a new DeepSeek API provider.
func NewDeepSeekAPIProvider(k8sClient *k8s.Client) *DeepSeekAPIProvider {
	return &DeepSeekAPIProvider{k8sClient: k8sClient, baseURL: DeepSeekDefaultBaseURL}
}

func (p *DeepSeekAPIProvider) Name() string {
	return "DeepSeek API"
}

func (p *DeepSeekAPIProvider) IsAvailable() (bool, string) {
	status, _ := GetAPIKeyStatus(VendorDeepSeek)
	switch status {
	case APIKeyStatusEnv:
		return true, "API key set via DEEPSEEK_API_KEY environment variable"
	case APIKeyStatusConfigured:
		return true, "API key configured"
	default:
		return false, "API key not configured. Set DEEPSEEK_API_KEY or configure in Settings → AI."
	}
}

// SupportsSession returns false — the API is stateless.
func (p *DeepSeekAPIProvider) SupportsSession() bool {
	return false
}

// Capabilities returns the provider's capabilities.
func (p *DeepSeekAPIProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		SupportsStreaming: true,
		SupportsSessions:  false,
		SupportedTools:    nil, // all tools supported (none for deepseek-reasoner)
		MaxContextLength:  128000,
	}
}

// StartSession is not supported by the API provider.
func (p *DeepSeekAPIProvider) StartSession(_, _, _, _ string, _, _ []string, _ func(StreamEvent)) (Session, error) {
	return nil, fmt.Errorf("DeepSeek API does not support persistent sessions")
}

// SendMessage implements the Provider interface with a streaming tool-use loop.
// Models without tool support get an empty tool list, so any tool call they
// still make is rejected by the allowlist.
func (p *DeepSeekAPIProvider) SendMessage(ctx context.Context, req Request, onChunk func(StreamEvent)) error {
	apiKey, _ := ResolveAPIKey(VendorDeepSeek)
	if apiKey == "" {
		return fmt.Errorf("DeepSeek API key not configured")
	}
	if !deepSeekSupportsTools(req.Model) {
		req.AllowedTools = nil
	}
	client := newOpenAIClient(p.baseURL, apiKey)
	return runOpenAIToolLoop(ctx, client, p.k8sClient, req, req.Model, "DeepSeek API", lookupDeepSeekPricing, onChunk)
}

// lookupDeepSeekPricing reports no price: DeepSeek list prices change often, so
// the provider reports token usage without a cost.
func lookupDeepSeekPricing(string) (modelPricing, bool) {
	return modelPricing{}, false
}

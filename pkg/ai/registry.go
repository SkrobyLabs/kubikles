package ai

import (
	"fmt"
	"sync"
)

// ProviderFactory is a function that creates a new Provider instance.
type ProviderFactory func() Provider

// ModelInfo describes a suggested model for a provider.
type ModelInfo struct {
	Name  string `json:"name"`  // e.g. "sonnet"
	Label string `json:"label"` // e.g. "Sonnet (Fast)"
}

// providerRegistration bundles a factory with its suggested models.
type providerRegistration struct {
	Factory ProviderFactory
	Models  []ModelInfo
}

// Registry manages AI provider registrations and lookups.
// It remembers registration order so that fallback selection is deterministic.
type Registry struct {
	registrations map[string]providerRegistration
	order         []string // registry keys in first-registration order
	mu            sync.RWMutex
}

// NewRegistry creates a new empty provider registry.
func NewRegistry() *Registry {
	return &Registry{
		registrations: make(map[string]providerRegistration),
	}
}

// Register adds a provider factory to the registry with its suggested models.
// The name should be a unique identifier for the provider (e.g., "claude-cli").
// Registering a name again replaces its factory and models but keeps its
// original position in the order.
func (r *Registry) Register(name string, factory ProviderFactory, models []ModelInfo) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.registrations[name]; !exists {
		r.order = append(r.order, name)
	}
	r.registrations[name] = providerRegistration{Factory: factory, Models: models}
}

// Get returns a provider factory by name, or nil if not found.
func (r *Registry) Get(name string) ProviderFactory {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if reg, ok := r.registrations[name]; ok {
		return reg.Factory
	}
	return nil
}

// List returns the names of all registered providers in registration order.
func (r *Registry) List() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return append([]string(nil), r.order...)
}

// GetFirstAvailable returns the first provider, in registration order, that
// reports as available. If no provider is available, returns nil and an error.
func (r *Registry) GetFirstAvailable() (Provider, error) {
	provider, _, err := r.GetFirstAvailableWithID()
	return provider, err
}

// GetFirstAvailableWithID returns the first available provider, in
// registration order, and its registry key.
func (r *Registry) GetFirstAvailableWithID() (Provider, string, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	for _, name := range r.order {
		provider := r.registrations[name].Factory()
		if available, _ := provider.IsAvailable(); available {
			return provider, name, nil
		}
	}

	return nil, "", fmt.Errorf("no AI provider available")
}

// CreateProvider creates a new provider instance by name.
// Returns an error if the provider is not registered.
func (r *Registry) CreateProvider(name string) (Provider, error) {
	r.mu.RLock()
	reg, ok := r.registrations[name]
	r.mu.RUnlock()

	if !ok {
		return nil, fmt.Errorf("provider %q not registered", name)
	}

	return reg.Factory(), nil
}

// GetModels returns the suggested models for each registered provider.
func (r *Registry) GetModels() map[string][]ModelInfo {
	r.mu.RLock()
	defer r.mu.RUnlock()
	result := make(map[string][]ModelInfo, len(r.registrations))
	for name, reg := range r.registrations {
		result[name] = reg.Models
	}
	return result
}

// DefaultRegistry is the global default provider registry.
// Providers are registered in init() functions.
var DefaultRegistry = NewRegistry()

// AnthropicModels are the suggested models for the Anthropic API provider.
// Name values (sonnet/opus/haiku) are the stable aliases stored in user config;
// only the labels are refreshed when the underlying model versions change.
var AnthropicModels = []ModelInfo{
	{Name: "sonnet", Label: "Sonnet 5 (Balanced)"},
	{Name: "opus", Label: "Opus 4.8 (Smartest)"},
	{Name: "haiku", Label: "Haiku 4.5 (Fastest)"},
}

// AnthropicVertexModels are the suggested models for the Claude on Vertex AI
// provider. The aliases match AnthropicModels; mapVertexModel turns them into
// Vertex AI model IDs.
var AnthropicVertexModels = []ModelInfo{
	{Name: "sonnet", Label: "Sonnet 5 (Balanced)"},
	{Name: "opus", Label: "Opus 4.8 (Smartest)"},
	{Name: "haiku", Label: "Haiku 4.5 (Fastest)"},
}

// AnthropicBedrockModels are the suggested models for the Claude on Amazon Bedrock provider.
// The aliases map to Bedrock inference profile IDs for the configured region (see mapBedrockModel).
var AnthropicBedrockModels = []ModelInfo{
	{Name: "sonnet", Label: "Sonnet 5 (Balanced)"},
	{Name: "opus", Label: "Opus 4.8 (Smartest)"},
	{Name: "haiku", Label: "Haiku 4.5 (Fastest)"},
}

// ClaudeCLIModels are the suggested models for the Claude Code CLI provider.
// The names are Claude Code model aliases, which the CLI resolves to the
// latest version of each model family.
var ClaudeCLIModels = []ModelInfo{
	{Name: "sonnet", Label: "Sonnet (Balanced)"},
	{Name: "opus", Label: "Opus (Smartest)"},
	{Name: "haiku", Label: "Haiku (Fastest)"},
}

// OpenAIModels are the suggested models for the OpenAI API provider. Names are
// OpenAI model IDs and are sent to the API as is.
var OpenAIModels = []ModelInfo{
	{Name: "gpt-5.5", Label: "GPT-5.5"},
	{Name: "gpt-5.4", Label: "GPT-5.4"},
	{Name: "gpt-5.4-mini", Label: "GPT-5.4 Mini (Fast)"},
}

// GeminiAPIModels are the suggested models for the Gemini API provider. Names
// are Gemini model IDs and are sent to the API as is. The -latest aliases
// resolve to the newest Pro and Flash models, so they stay current without
// updates here; the pinned 2.5 models also report cost.
var GeminiAPIModels = []ModelInfo{
	{Name: "gemini-pro-latest", Label: "Gemini Pro (Latest)"},
	{Name: "gemini-flash-latest", Label: "Gemini Flash (Latest, Fast)"},
	{Name: "gemini-2.5-pro", Label: "Gemini 2.5 Pro"},
	{Name: "gemini-2.5-flash", Label: "Gemini 2.5 Flash (Fast)"},
}

// GeminiVertexModels are the suggested models for the Gemini on Vertex AI
// provider. Names are Vertex AI model IDs and are sent as is. Vertex AI has no
// -latest aliases, so the list pins model versions.
var GeminiVertexModels = []ModelInfo{
	{Name: "gemini-2.5-pro", Label: "Gemini 2.5 Pro"},
	{Name: "gemini-2.5-flash", Label: "Gemini 2.5 Flash (Fast)"},
	{Name: "gemini-2.5-flash-lite", Label: "Gemini 2.5 Flash-Lite (Fastest)"},
}

// DeepSeekModels are the suggested models for the DeepSeek API provider. Names
// are DeepSeek model IDs and are sent to the API as is. deepseek-reasoner is
// sent no tools (see deepSeekNoToolModels).
var DeepSeekModels = []ModelInfo{
	{Name: "deepseek-chat", Label: "DeepSeek Chat"},
	{Name: "deepseek-reasoner", Label: "DeepSeek Reasoner (No tools)"},
}

// CodexModels are the suggested models for the Codex CLI provider.
var CodexModels = []ModelInfo{
	{Name: "gpt-5.5", Label: "GPT-5.5"},
	{Name: "gpt-5.4", Label: "GPT-5.4"},
	{Name: "gpt-5.4-mini", Label: "GPT-5.4 Mini (Fast)"},
	{Name: "gpt-5.3-codex-spark", Label: "GPT-5.3 Codex Spark (Preview)"},
}

// GeminiModels are the suggested models for the Gemini CLI provider. "pro" and
// "flash" are Gemini CLI aliases that resolve to the newest Pro and Flash
// models the user's account can use, so they stay current without updates here.
var GeminiModels = []ModelInfo{
	{Name: "pro", Label: "Gemini Pro (Latest)"},
	{Name: "flash", Label: "Gemini Flash (Fast)"},
}

func init() {
	// Only register the CLI providers in DefaultRegistry (no dependencies).
	// anthropic-api is registered by newAIManager which has *k8s.Client.
	DefaultRegistry.Register("claude-cli", func() Provider {
		return NewClaudeCLIProvider()
	}, ClaudeCLIModels)
	DefaultRegistry.Register("codex-cli", func() Provider {
		return NewCodexCLIProvider()
	}, CodexModels)
}

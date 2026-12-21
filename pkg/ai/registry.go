package ai

import (
	"context"
	"fmt"
	"log"
	"sync"
	"time"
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

// Defaults for runtime model lists (see Registry.GetModels).
const (
	// ModelListTimeout bounds one provider's ListModels call.
	ModelListTimeout = 5 * time.Second
	// ModelListCacheTTL is how long a successful runtime model list is reused.
	ModelListCacheTTL = time.Hour
)

// modelCacheEntry is a cached runtime model list of one provider.
type modelCacheEntry struct {
	models    []ModelInfo
	fetchedAt time.Time
}

// Registry manages AI provider registrations and lookups.
// It remembers registration order so that fallback selection is deterministic.
type Registry struct {
	registrations map[string]providerRegistration
	order         []string // registry keys in first-registration order
	mu            sync.RWMutex

	// Runtime model list cache, keyed by registry key. modelGen counts
	// invalidations per provider, so a list fetched before an invalidation
	// is not stored after it.
	cacheMu    sync.Mutex
	modelCache map[string]modelCacheEntry
	modelGen   map[string]uint64

	listTimeout time.Duration    // per-provider ListModels timeout
	cacheTTL    time.Duration    // lifetime of a cached model list
	now         func() time.Time // clock (tests replace it)
}

// NewRegistry creates a new empty provider registry.
func NewRegistry() *Registry {
	return &Registry{
		registrations: make(map[string]providerRegistration),
		modelCache:    make(map[string]modelCacheEntry),
		modelGen:      make(map[string]uint64),
		listTimeout:   ModelListTimeout,
		cacheTTL:      ModelListCacheTTL,
		now:           time.Now,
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

// GetModels returns the model list of each registered provider.
//
// A provider that is available and implements ModelLister is asked for its
// runtime list. The calls run in parallel, each bounded by the list timeout.
// A successful, non-empty result is cached per provider for the cache TTL.
// On error, timeout or an empty result the provider's static list (given to
// Register) is returned and nothing is cached. Unavailable providers and
// providers without a ModelLister get their static list without a backend call.
func (r *Registry) GetModels(ctx context.Context) map[string][]ModelInfo {
	r.mu.RLock()
	regs := make(map[string]providerRegistration, len(r.registrations))
	for name, reg := range r.registrations {
		regs[name] = reg
	}
	r.mu.RUnlock()

	result := make(map[string][]ModelInfo, len(regs))
	var resultMu sync.Mutex
	var wg sync.WaitGroup
	for name, reg := range regs {
		wg.Add(1)
		go func(name string, reg providerRegistration) {
			defer wg.Done()
			models := r.modelsFor(ctx, name, reg)
			resultMu.Lock()
			result[name] = models
			resultMu.Unlock()
		}(name, reg)
	}
	wg.Wait()
	return result
}

// modelsFor returns the runtime model list of one provider, or its static list.
func (r *Registry) modelsFor(ctx context.Context, name string, reg providerRegistration) []ModelInfo {
	static := cloneModels(reg.Models)
	if reg.Factory == nil {
		return static
	}
	provider := reg.Factory()
	lister, ok := provider.(ModelLister)
	if !ok {
		return static
	}
	if available, _ := provider.IsAvailable(); !available {
		return static
	}
	if models, ok := r.cachedModels(name); ok {
		return models
	}

	gen := r.generation(name)
	models, err := r.listWithTimeout(ctx, lister)
	if err != nil {
		// Errors from ListModels carry status codes, never credentials.
		log.Printf("[AI] Model list for %s unavailable, using built-in list: %v", name, err)
		return static
	}
	models = dedupeModels(models)
	if len(models) == 0 {
		log.Printf("[AI] Model list for %s is empty, using built-in list", name)
		return static
	}
	r.storeModels(name, gen, models)
	return cloneModels(models)
}

// listWithTimeout calls ListModels with the registry's timeout. It returns at
// the deadline even if the provider ignores context cancellation.
func (r *Registry) listWithTimeout(ctx context.Context, lister ModelLister) ([]ModelInfo, error) {
	ctx, cancel := context.WithTimeout(ctx, r.listTimeout)
	defer cancel()

	type listResult struct {
		models []ModelInfo
		err    error
	}
	done := make(chan listResult, 1)
	go func() {
		models, err := lister.ListModels(ctx)
		done <- listResult{models, err}
	}()
	select {
	case res := <-done:
		return res.models, res.err
	case <-ctx.Done():
		return nil, fmt.Errorf("model list request: %w", ctx.Err())
	}
}

func (r *Registry) cachedModels(name string) ([]ModelInfo, bool) {
	r.cacheMu.Lock()
	defer r.cacheMu.Unlock()
	entry, ok := r.modelCache[name]
	if !ok || r.now().Sub(entry.fetchedAt) >= r.cacheTTL {
		return nil, false
	}
	return cloneModels(entry.models), true
}

func (r *Registry) generation(name string) uint64 {
	r.cacheMu.Lock()
	defer r.cacheMu.Unlock()
	return r.modelGen[name]
}

// storeModels caches models unless the provider was invalidated since gen.
func (r *Registry) storeModels(name string, gen uint64, models []ModelInfo) {
	r.cacheMu.Lock()
	defer r.cacheMu.Unlock()
	if r.modelGen[name] != gen {
		return
	}
	r.modelCache[name] = modelCacheEntry{models: cloneModels(models), fetchedAt: r.now()}
}

// InvalidateModels drops the cached runtime model lists of the named
// providers, so the next GetModels call queries them again. Call it when a
// provider's configuration (API key, region, project, profile) changes.
func (r *Registry) InvalidateModels(names ...string) {
	r.cacheMu.Lock()
	defer r.cacheMu.Unlock()
	for _, name := range names {
		delete(r.modelCache, name)
		r.modelGen[name]++
	}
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

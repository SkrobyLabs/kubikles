package app

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"sort"
	"time"

	"kubikles/pkg/ai"
	"kubikles/pkg/k8s"
	"kubikles/pkg/tools"
)

var aiPlugin = bundledPlugin{
	id:          "ai",
	name:        "AI Assistant",
	description: "Chat with a configured provider and explain Issue Detector findings.",
	start: func(a *App, _ fs.FS) pluginHooks {
		manager := newAIManager(a.k8sClient)
		manager.SetEmitter(a.emitter, a.ctx)
		a.aiManager = manager
		return pluginHooks{
			disconnect: manager,
			stop:       func(context.Context) { manager.CloseAllSessions() },
		}
	},
}

var errAIDisabled = errors.New("AI Assistant plugin is disabled")

// newAIManager creates an AI manager using a registry with all providers.
// k8sClient is needed by the API providers for in-process tool execution.
func newAIManager(k8sClient *k8s.Client) *ai.Manager {
	registry := ai.NewRegistry()
	registry.Register("anthropic-api", func() ai.Provider {
		return ai.NewAnthropicAPIProvider(k8sClient)
	}, ai.AnthropicModels)
	registry.Register("anthropic-vertex", func() ai.Provider {
		return ai.NewAnthropicVertexProvider(k8sClient)
	}, ai.AnthropicVertexModels)
	registry.Register("anthropic-bedrock", func() ai.Provider {
		return ai.NewAnthropicBedrockProvider(k8sClient)
	}, ai.AnthropicBedrockModels)
	registry.Register("openai-api", func() ai.Provider {
		return ai.NewOpenAIAPIProvider(k8sClient)
	}, ai.OpenAIModels)
	registry.Register("gemini-api", func() ai.Provider {
		return ai.NewGeminiAPIProvider(k8sClient)
	}, ai.GeminiAPIModels)
	registry.Register("gemini-vertex", func() ai.Provider {
		return ai.NewGeminiVertexProvider(k8sClient)
	}, ai.GeminiVertexModels)
	registry.Register("deepseek-api", func() ai.Provider {
		return ai.NewDeepSeekAPIProvider(k8sClient)
	}, ai.DeepSeekModels)
	registry.Register("claude-cli", func() ai.Provider {
		return ai.NewClaudeCLIProvider()
	}, ai.ClaudeCLIModels)
	registry.Register("codex-cli", func() ai.Provider {
		return ai.NewCodexCLIProvider()
	}, ai.CodexModels)
	registry.Register("gemini-cli", func() ai.Provider {
		return ai.NewGeminiCLIProvider()
	}, ai.GeminiModels)

	// Fall back to anthropic-api but keep the registry: a provider configured after startup
	// (an API key or Amazon Bedrock settings) can then still be selected.
	mgr, err := ai.NewManagerWithFallback(registry, "anthropic-api")
	if err != nil {
		fmt.Printf("AI registry lookup failed (%v), falling back to Anthropic API\n", err)
		return ai.NewManager(ai.NewAnthropicAPIProvider(k8sClient))
	}
	return mgr
}

// SetAIBedrockConfig applies the ai.bedrock.region and ai.bedrock.profile settings used by the
// anthropic-bedrock provider. Credentials come from the AWS credential chain; none are stored.
func (a *App) SetAIBedrockConfig(region, profile string) {
	if a.aiManager == nil {
		return
	}
	before := ai.GetBedrockSettings()
	ai.SetBedrockSettings(ai.BedrockSettings{Region: region, Profile: profile})
	if ai.GetBedrockSettings() != before {
		a.invalidateAIModels("anthropic-bedrock")
	}
}

// apiKeyVendorProviders maps an API key vendor to the providers that use its key.
var apiKeyVendorProviders = map[string][]string{
	ai.VendorAnthropic: {"anthropic-api"},
	ai.VendorOpenAI:    {"openai-api"},
	ai.VendorGemini:    {"gemini-api"},
	ai.VendorDeepSeek:  {"deepseek-api"},
}

// vertexProviders are the providers that use the ai.vertex.* settings.
var vertexProviders = []string{"anthropic-vertex", "gemini-vertex"}

// invalidateAIModels drops the cached runtime model lists of the given
// providers after their configuration changed.
func (a *App) invalidateAIModels(providerIDs ...string) {
	if a.aiManager == nil {
		return
	}
	if registry := a.aiManager.Registry(); registry != nil {
		registry.InvalidateModels(providerIDs...)
	}
}

// AIProviderStatus represents the availability status of the AI provider
type AIProviderStatus struct {
	Available bool   `json:"available"`
	Status    string `json:"status"`
	Provider  string `json:"provider"`
}

// CheckAIProvider checks if the configured AI provider is available
func (a *App) CheckAIProvider() AIProviderStatus {
	if a.aiManager == nil {
		return AIProviderStatus{Status: errAIDisabled.Error()}
	}
	available, status := a.aiManager.CheckProvider()
	return AIProviderStatus{Available: available, Status: status, Provider: a.aiManager.ProviderName()}
}

// TestAIProvider checks one registered provider without changing the active
// session, choosing a default, or sending a user message.
func (a *App) TestAIProvider(id, model string) AIProviderStatus {
	result := AIProviderStatus{Provider: id}
	if a.aiManager == nil || a.aiManager.Registry() == nil {
		result.Status = errAIDisabled.Error()
		return result
	}
	factory := a.aiManager.Registry().Get(id)
	if factory == nil {
		result.Status = "Unknown AI provider."
		return result
	}
	parent := a.ctx
	if parent == nil {
		parent = context.Background()
	}
	ctx, cancel := context.WithTimeout(parent, 12*time.Second)
	defer cancel()
	result.Available, result.Status = ai.CheckProviderConnection(ctx, factory(), model)
	return result
}

// AIProviderInfo describes a registered AI provider and its availability.
type AIProviderInfo struct {
	CLIArgs    []string `json:"cliArgs,omitempty"`
	Endpoint   string   `json:"endpoint"`
	Name       string   `json:"name"`
	ID         string   `json:"id"`
	Vendor     string   `json:"vendor"`     // model vendor: claude, openai, gemini or deepseek
	AccessMode string   `json:"accessMode"` // how Kubikles reaches the vendor: api, cli, vertex or bedrock
	Available  bool     `json:"available"`
	Status     string   `json:"status"`
}

// aiProviderKind maps each provider registry key to its vendor and access mode.
// Every provider registered in newAIManager must have an entry.
var aiProviderKind = map[string]struct{ Vendor, AccessMode string }{
	"anthropic-api":     {"claude", "api"},
	"anthropic-vertex":  {"claude", "vertex"},
	"anthropic-bedrock": {"claude", "bedrock"},
	"claude-cli":        {"claude", "cli"},
	"openai-api":        {"openai", "api"},
	"codex-cli":         {"openai", "cli"},
	"gemini-api":        {"gemini", "api"},
	"gemini-vertex":     {"gemini", "vertex"},
	"gemini-cli":        {"gemini", "cli"},
	"deepseek-api":      {"deepseek", "api"},
}

// GetAIProviders returns all registered AI providers and their availability status.
func (a *App) GetAIProviders() []AIProviderInfo {
	if a.aiManager == nil || a.aiManager.Registry() == nil {
		return nil
	}
	registry := a.aiManager.Registry()
	var providers []AIProviderInfo
	for _, id := range registry.List() {
		factory := registry.Get(id)
		if factory == nil {
			continue
		}
		p := factory()
		available, status := p.IsAvailable()
		kind := aiProviderKind[id]
		providers = append(providers, AIProviderInfo{
			Name:       p.Name(),
			CLIArgs:    ai.ManagedCLIArgs(id),
			Endpoint:   ai.ProviderEndpoint(id),
			ID:         id,
			Vendor:     kind.Vendor,
			AccessMode: kind.AccessMode,
			Available:  available,
			Status:     status,
		})
	}
	return providers
}

// AIModelOption describes a single model choice for the frontend dropdown.
type AIModelOption struct {
	Value         string `json:"value"`         // compound "provider-id/model-name"
	Label         string `json:"label"`         // display label for the model
	Provider      string `json:"provider"`      // provider registry key
	ProviderLabel string `json:"providerLabel"` // human-readable provider name
	Available     bool   `json:"available"`     // whether the provider is currently available
}

// GetAIModels returns available AI model options grouped by provider. Model
// lists come from the provider backends or CLIs at runtime where possible
// (cached for an hour), else from the built-in lists; see Registry.GetModels.
func (a *App) GetAIModels() []AIModelOption {
	if a.aiManager == nil || a.aiManager.Registry() == nil {
		return nil
	}
	registry := a.aiManager.Registry()
	ctx := a.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	models := registry.GetModels(ctx)

	// Build availability map
	providerAvail := make(map[string]bool)
	providerLabel := make(map[string]string)
	for _, id := range registry.List() {
		factory := registry.Get(id)
		if factory == nil {
			continue
		}
		p := factory()
		avail, _ := p.IsAvailable()
		providerAvail[id] = avail
		providerLabel[id] = p.Name()
	}

	var options []AIModelOption
	for provID, modelList := range models {
		for _, m := range modelList {
			options = append(options, AIModelOption{
				Value:         provID + "/" + m.Name,
				Label:         m.Label,
				Provider:      provID,
				ProviderLabel: providerLabel[provID],
				Available:     providerAvail[provID],
			})
		}
	}

	// Sort: available first, then by provider. Within a provider the list
	// order is kept (aliases first, then runtime models newest first).
	sort.SliceStable(options, func(i, j int) bool {
		if options[i].Available != options[j].Available {
			return options[i].Available
		}
		return options[i].Provider < options[j].Provider
	})

	return options
}

// GetToolDiscovery returns tool definitions and view/action mappings for the frontend.
// This allows the frontend to dynamically determine which tools are relevant for each view.
func (a *App) GetToolDiscovery() tools.ToolDiscoveryResponse {
	if a.aiManager == nil {
		return tools.ToolDiscoveryResponse{}
	}
	return tools.DefaultToolRegistry.GetDiscoveryResponse()
}

// StartAISession creates a new AI chat session and returns the session ID.
// clientID is the WebSocket client ID for server mode (pass empty string for desktop mode).
func (a *App) StartAISession(clientID string) string {
	if a.aiManager == nil {
		return ""
	}
	return a.aiManager.StartSession(clientID)
}

// SendAIMessage sends a message in an AI session. Streams response via ai:response events.
// Returns true if the request was successfully initiated, false if it failed immediately.
func (a *App) SendAIMessage(sessionID, message, systemPrompt, model string, allowedTools []string, allowedCommands []string, timeoutSeconds int, cliOption, reviewedContext string) bool {
	if a.aiManager == nil {
		return false
	}
	req := ai.Request{SessionID: sessionID, Message: message, SystemPrompt: systemPrompt, Model: model,
		AllowedTools: allowedTools, AllowedCommands: allowedCommands, CLIOption: cliOption}
	if a.k8sClient != nil {
		req.K8sContext, req.ExtraKubeconfigPaths = a.k8sClient.ContextWithExtraPaths()
	}
	// A context switch can finish after the visible review and before this call.
	if req.K8sContext != reviewedContext {
		return false
	}
	return a.aiManager.SendRequest(req, timeoutSeconds)
}

// CancelAIRequest cancels the in-progress AI request for a session
func (a *App) CancelAIRequest(sessionID string) {
	if a.aiManager == nil {
		return
	}
	a.aiManager.CancelRequest(sessionID)
}

// ClearAISession resets an AI session (new session for fresh conversation). Returns new session ID.
func (a *App) ClearAISession(sessionID string) string {
	if a.aiManager == nil {
		return ""
	}
	return a.aiManager.ClearSession(sessionID)
}

// RestoreAISession starts a fresh session with the saved conversation's text.
func (a *App) RestoreAISession(sessionID string, transcript []map[string]string) string {
	if a.aiManager == nil {
		return ""
	}
	history := make([]ai.Message, 0, len(transcript))
	for _, turn := range transcript {
		role, content := turn["role"], turn["content"]
		if (role == "user" || role == "assistant") && content != "" {
			history = append(history, ai.Message{Role: role, Content: content})
		}
	}
	return a.aiManager.RestoreSession(sessionID, history)
}

// CloseAISession closes and cleans up an AI session
func (a *App) CloseAISession(sessionID string) {
	if a.aiManager == nil {
		return
	}
	a.aiManager.CloseSession(sessionID)
}

// SetAPIKey stores an API key for a vendor ("anthropic", "openai", "gemini",
// "deepseek") in the OS keyring, or a 0600 file when the keyring is unavailable.
func (a *App) SetAPIKey(vendor, key string) error {
	if a.aiManager == nil {
		return errAIDisabled
	}
	if err := ai.SaveAPIKey(vendor, key); err != nil {
		return err
	}
	a.invalidateAIModels(apiKeyVendorProviders[vendor]...)
	return nil
}

// GetAPIKeyStatus returns "env", "configured", or "not_set" for a vendor.
func (a *App) GetAPIKeyStatus(vendor string) (string, error) {
	if a.aiManager == nil {
		return "", errAIDisabled
	}
	return ai.GetAPIKeyStatus(vendor)
}

// SetVertexConfig applies the ai.vertex.project and ai.vertex.region settings
// used by the Claude and Gemini on Vertex AI providers.
func (a *App) SetVertexConfig(project, region string) {
	if a.aiManager == nil {
		return
	}
	before := ai.GetVertexConfig()
	ai.SetVertexConfig(project, region)
	if ai.GetVertexConfig() != before {
		a.invalidateAIModels(vertexProviders...)
	}
}

// ClearAPIKey removes the stored API key for a vendor.
func (a *App) ClearAPIKey(vendor string) error {
	if a.aiManager == nil {
		return errAIDisabled
	}
	err := ai.ClearAPIKey(vendor)
	a.invalidateAIModels(apiKeyVendorProviders[vendor]...)
	return err
}

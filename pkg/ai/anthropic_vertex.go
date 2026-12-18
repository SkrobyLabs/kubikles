package ai

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	"kubikles/pkg/k8s"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/option"
	"github.com/anthropics/anthropic-sdk-go/vertex"
	"golang.org/x/oauth2/google"
)

// vertexScope is the OAuth scope Vertex AI requests need.
const vertexScope = "https://www.googleapis.com/auth/cloud-platform"

// vertexCredsTTL is how long a credentials lookup result is reused. IsAvailable
// runs on every model list refresh, and the ADC lookup can probe the GCE
// metadata server, so the result is cached briefly.
const vertexCredsTTL = 30 * time.Second

// VertexConfig holds the Google Cloud settings for Vertex AI (settings
// ai.vertex.project and ai.vertex.region). Credentials are not stored; they
// come from Application Default Credentials.
type VertexConfig struct {
	Project string `json:"project"`
	Region  string `json:"region"`
}

var (
	vertexMu     sync.RWMutex
	vertexConfig VertexConfig

	vertexCredsMu      sync.Mutex
	vertexCredsChecked time.Time
	vertexCreds        *google.Credentials
	vertexCredsErr     error

	// findGoogleCredentials resolves Application Default Credentials. Tests replace it.
	findGoogleCredentials = google.FindDefaultCredentials
)

// SetVertexConfig stores the Vertex AI project and region from the settings.
func SetVertexConfig(project, region string) {
	vertexMu.Lock()
	defer vertexMu.Unlock()
	vertexConfig = VertexConfig{Project: strings.TrimSpace(project), Region: strings.TrimSpace(region)}
}

// GetVertexConfig returns the current Vertex AI project and region.
func GetVertexConfig() VertexConfig {
	vertexMu.RLock()
	defer vertexMu.RUnlock()
	return vertexConfig
}

// resolveVertexCredentials returns Application Default Credentials, reusing a
// recent lookup result. The lookup uses context.Background() on purpose: the
// returned token source keeps that context and uses it for every token
// refresh, and the credentials outlive the caller (they are cached and reused
// by later requests). A request or timeout context would be canceled by then,
// and token refreshes would fail with "context canceled".
func resolveVertexCredentials() (*google.Credentials, error) {
	vertexCredsMu.Lock()
	defer vertexCredsMu.Unlock()
	if !vertexCredsChecked.IsZero() && time.Since(vertexCredsChecked) < vertexCredsTTL {
		return vertexCreds, vertexCredsErr
	}
	vertexCreds, vertexCredsErr = findGoogleCredentials(context.Background(), vertexScope)
	vertexCredsChecked = time.Now()
	return vertexCreds, vertexCredsErr
}

// resetVertexCredentialsCache forgets the cached credentials lookup (tests).
func resetVertexCredentialsCache() {
	vertexCredsMu.Lock()
	defer vertexCredsMu.Unlock()
	vertexCredsChecked = time.Time{}
	vertexCreds = nil
	vertexCredsErr = nil
}

// AnthropicVertexProvider implements Provider using Claude models on Google
// Vertex AI. It shares the tool loop with AnthropicAPIProvider and differs
// only in client setup and model IDs.
type AnthropicVertexProvider struct {
	k8sClient *k8s.Client
	// extraOpts are appended to the client options (tests point the client
	// at a local server with option.WithBaseURL).
	extraOpts []option.RequestOption
}

// NewAnthropicVertexProvider creates a new Claude on Vertex AI provider.
func NewAnthropicVertexProvider(k8sClient *k8s.Client) *AnthropicVertexProvider {
	return &AnthropicVertexProvider{k8sClient: k8sClient}
}

func (p *AnthropicVertexProvider) Name() string {
	return "Claude on Vertex AI"
}

func (p *AnthropicVertexProvider) IsAvailable() (bool, string) {
	cfg := GetVertexConfig()
	var missing []string
	if cfg.Project == "" {
		missing = append(missing, "project (ai.vertex.project)")
	}
	if cfg.Region == "" {
		missing = append(missing, "region (ai.vertex.region)")
	}
	if len(missing) > 0 {
		return false, fmt.Sprintf("Vertex AI %s not set. Configure in Settings → AI.", strings.Join(missing, " and "))
	}

	if _, err := resolveVertexCredentials(); err != nil {
		return false, "Google Cloud credentials not found. Run `gcloud auth application-default login` or set GOOGLE_APPLICATION_CREDENTIALS."
	}
	return true, fmt.Sprintf("Using Application Default Credentials for project %s in %s", cfg.Project, cfg.Region)
}

// SupportsSession returns false — the API is stateless.
func (p *AnthropicVertexProvider) SupportsSession() bool {
	return false
}

// Capabilities returns the provider's capabilities.
func (p *AnthropicVertexProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		SupportsStreaming: true,
		SupportsSessions:  false,
		SupportedTools:    nil,
		MaxContextLength:  200000,
	}
}

// StartSession is not supported by the Vertex AI provider.
func (p *AnthropicVertexProvider) StartSession(_, _, _, _ string, _, _ []string, _ func(StreamEvent)) (Session, error) {
	return nil, fmt.Errorf("vertex AI does not support persistent sessions")
}

// SendMessage implements the Provider interface with a streaming tool-use loop.
func (p *AnthropicVertexProvider) SendMessage(ctx context.Context, req Request, onChunk func(StreamEvent)) error {
	cfg := GetVertexConfig()
	if cfg.Project == "" || cfg.Region == "" {
		return fmt.Errorf("vertex AI project and region must be set in Settings → AI")
	}
	creds, err := resolveVertexCredentials()
	if err != nil {
		return fmt.Errorf("google cloud credentials not found: %w", err)
	}
	// WithCredentials (unlike WithGoogleAuth) takes resolved credentials, so a
	// missing ADC is reported above instead of panicking inside the SDK.
	opts := append([]option.RequestOption{vertex.WithCredentials(ctx, cfg.Region, cfg.Project, creds)}, p.extraOpts...)
	client := anthropic.NewClient(opts...)
	return runAnthropicToolLoop(ctx, client, p.k8sClient, req, mapVertexModel(req.Model), "vertex AI", onChunk)
}

// mapVertexModel maps short model aliases to Vertex AI Claude model IDs.
// Vertex AI names Haiku 4.5 with a version date suffix; later models use the
// same ID as the Anthropic API. Full model IDs pass through unchanged.
func mapVertexModel(name string) anthropic.Model {
	switch name {
	case "sonnet":
		return anthropic.Model("claude-sonnet-5")
	case "opus":
		return anthropic.Model("claude-opus-4-8")
	case "haiku":
		return anthropic.Model("claude-haiku-4-5@20251001")
	default:
		return anthropic.Model(name)
	}
}

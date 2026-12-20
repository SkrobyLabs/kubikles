package ai

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"kubikles/pkg/k8s"

	"golang.org/x/oauth2"
)

// GeminiVertexProvider implements Provider using Gemini models on Google
// Vertex AI. It shares the generateContent client and tool loop with
// GeminiAPIProvider and differs only in base URL and authentication: the
// project and region come from the ai.vertex.* settings (SetVertexConfig) and
// credentials from Application Default Credentials, as for Claude on Vertex AI.
type GeminiVertexProvider struct {
	k8sClient *k8s.Client
	// endpoint overrides the Vertex AI host root (tests point it at a local server).
	endpoint string
}

// NewGeminiVertexProvider creates a new Gemini on Vertex AI provider.
func NewGeminiVertexProvider(k8sClient *k8s.Client) *GeminiVertexProvider {
	return &GeminiVertexProvider{k8sClient: k8sClient}
}

func (p *GeminiVertexProvider) Name() string {
	return "Gemini on Vertex AI"
}

// IsAvailable reports whether the project, region and credentials are set,
// and names the missing item when not. The checks are the same as for Claude
// on Vertex AI, since both use the same settings and credentials.
func (p *GeminiVertexProvider) IsAvailable() (bool, string) {
	return NewAnthropicVertexProvider(nil).IsAvailable()
}

// SupportsSession returns false — the API is stateless.
func (p *GeminiVertexProvider) SupportsSession() bool {
	return false
}

// Capabilities returns the provider's capabilities.
func (p *GeminiVertexProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		SupportsStreaming: true,
		SupportsSessions:  false,
		SupportedTools:    nil, // all tools supported
		MaxContextLength:  1048576,
	}
}

// StartSession is not supported by the Vertex AI provider.
func (p *GeminiVertexProvider) StartSession(_, _, _, _ string, _, _ []string, _ func(StreamEvent)) (Session, error) {
	return nil, fmt.Errorf("vertex AI does not support persistent sessions")
}

// SendMessage implements the Provider interface with a streaming tool-use loop.
func (p *GeminiVertexProvider) SendMessage(ctx context.Context, req Request, onChunk func(StreamEvent)) error {
	cfg := GetVertexConfig()
	if cfg.Project == "" || cfg.Region == "" {
		return fmt.Errorf("vertex AI project and region must be set in Settings → AI")
	}
	creds, err := resolveVertexCredentials()
	if err != nil {
		return fmt.Errorf("google cloud credentials not found: %w", err)
	}
	client := newGeminiClient(geminiVertexBaseURL(p.endpoint, cfg), geminiBearerAuth(creds.TokenSource))
	return runGeminiToolLoop(ctx, client, p.k8sClient, req, req.Model, "vertex AI", onChunk)
}

// geminiVertexBaseURL returns the publisher base URL for Google models in the
// configured project and region. The global region has no regional host.
// endpoint overrides the host root when set.
func geminiVertexBaseURL(endpoint string, cfg VertexConfig) string {
	if endpoint == "" {
		if cfg.Region == "global" {
			endpoint = "https://aiplatform.googleapis.com"
		} else {
			endpoint = fmt.Sprintf("https://%s-aiplatform.googleapis.com", cfg.Region)
		}
	}
	return fmt.Sprintf("%s/v1/projects/%s/locations/%s/publishers/google",
		strings.TrimRight(endpoint, "/"), url.PathEscape(cfg.Project), url.PathEscape(cfg.Region))
}

// geminiBearerAuth authenticates requests with an OAuth access token from ts.
func geminiBearerAuth(ts oauth2.TokenSource) func(*http.Request) error {
	return func(r *http.Request) error {
		if ts == nil {
			return fmt.Errorf("google cloud credentials have no token source")
		}
		tok, err := ts.Token()
		if err != nil {
			return fmt.Errorf("get google cloud access token: %w", err)
		}
		tok.SetAuthHeader(r)
		return nil
	}
}

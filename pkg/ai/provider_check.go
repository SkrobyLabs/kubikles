package ai

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
)

// ProviderEndpoint returns a display label. Never include URI credentials,
// query parameters, or a path supplied by an environment variable.
func ProviderEndpoint(id string) string {
	switch id {
	case "anthropic-api":
		if endpoint, ok := os.LookupEnv("ANTHROPIC_BASE_URL"); ok {
			u, err := url.Parse(endpoint)
			if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
				return "Custom Anthropic endpoint (check ANTHROPIC_BASE_URL)"
			}
			return u.Scheme + "://" + u.Host + " (environment)"
		}
		return "https://api.anthropic.com"
	case "openai-api":
		return OpenAIDefaultBaseURL
	case "gemini-api":
		return GeminiDefaultBaseURL
	case "deepseek-api":
		return DeepSeekDefaultBaseURL
	case "anthropic-vertex", "gemini-vertex":
		region := GetVertexConfig().Region
		if region == "" {
			return "Vertex AI · choose a region"
		}
		if region == "global" {
			return "https://aiplatform.googleapis.com"
		}
		return "https://" + region + "-aiplatform.googleapis.com"
	case "anthropic-bedrock":
		region := GetBedrockSettings().Region
		if region == "" {
			return "Bedrock runtime · choose a region"
		}
		return "Amazon Bedrock runtime · " + region
	case "claude-cli", "codex-cli", "gemini-cli":
		return "Local " + strings.TrimSuffix(id, "-cli") + " CLI · service selected by the CLI"
	}
	return ""
}

var statusCode = regexp.MustCompile(`\bHTTP [45][0-9]{2}\b`)

// CheckProviderConnection never starts a session or invokes a model or tool.
// Test the selected provider directly so a cached or bundled model catalog
// can't turn a failed connection into a successful result.
func CheckProviderConnection(ctx context.Context, p Provider, model string) (bool, string) {
	if ready, _ := p.IsAvailable(); !ready {
		return false, "Provider setup is incomplete. Check the status and credentials above."
	}
	if cli, ok := p.(interface{ resolveCLI() (string, error) }); ok {
		path, err := cli.resolveCLI()
		if err != nil || exec.CommandContext(ctx, path, "--version").Run() != nil {
			return false, "The local command did not complete its version check."
		}
		return true, "Local CLI responded to --version. Login and service access were not tested."
	}
	switch p.(type) {
	case *AnthropicVertexProvider, *GeminiVertexProvider:
		return checkVertexLocation(ctx)
	}
	lister, ok := p.(ModelLister)
	if !ok {
		return false, "A connection check is unavailable for this provider."
	}
	models, err := lister.ListModels(ctx)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || ctx.Err() != nil {
			return false, "The model catalog request timed out."
		}
		// Keep arbitrary responses and provider error text out of the UI.
		if status := statusCode.FindString(err.Error()); status != "" {
			return false, "Model catalog returned " + status + ". Check credentials and catalog access."
		}
		return false, "Could not read the model catalog. Check network, credentials and list permissions."
	}
	for _, m := range models {
		if m.Name == model && model != "" {
			return true, "Model catalog responded. The selection is listed. Inference access was not tested."
		}
	}
	return true, "Model catalog responded. The selected model was not listed. Check its identifier and access."
}

func checkVertexLocation(ctx context.Context) (bool, string) {
	cfg := GetVertexConfig()
	creds, err := resolveVertexCredentials()
	if err != nil || creds == nil {
		return false, "Google Cloud credentials unavailable."
	}
	// Use the fixed API origin and escaped path segments, never a host
	// constructed from user input. This only reads location metadata.
	endpoint := "https://aiplatform.googleapis.com/v1/projects/" + url.PathEscape(cfg.Project) + "/locations/" + url.PathEscape(cfg.Region)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil || geminiBearerAuth(creds.TokenSource)(req) != nil {
		return false, "Could not authorize the Vertex AI location request."
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(req)
	if err != nil {
		return false, "Could not reach the Vertex AI location service."
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return false, fmt.Sprintf("Vertex AI returned HTTP %d. Check project, region and location access.", response.StatusCode)
	}
	return true, "Vertex AI confirmed the project location. Model access was not tested."
}

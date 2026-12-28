package ai

import (
	"context"
	"errors"
	"strings"
	"testing"
)

type failingCatalog struct{ *MockProvider }

func (f failingCatalog) ListModels(context.Context) ([]ModelInfo, error) {
	return nil, errors.New("HTTP 403 from http://someone:fake@localhost")
}

func TestProviderCheck(t *testing.T) {
	p := failingCatalog{NewMockProvider()}
	ok, status := CheckProviderConnection(context.Background(), p, "model")
	if ok || strings.Contains(status, "fake") || !strings.Contains(status, "HTTP 403") {
		t.Fatal(status)
	}
	p.SetAvailable(false, "internal diagnostic")
	ok, status = CheckProviderConnection(context.Background(), p, "model")
	if ok || strings.Contains(status, "internal") || !strings.Contains(status, "setup") {
		t.Fatal(status)
	}
}

func TestProviderEndpoint(t *testing.T) {
	t.Setenv("ANTHROPIC_BASE_URL", "https://someone:fake@proxy.example/path?key=private")
	if got := ProviderEndpoint("anthropic-api"); got != "https://proxy.example (environment)" {
		t.Fatal(got)
	}
	for _, id := range []string{"openai-api", "gemini-api", "deepseek-api", "claude-cli", "gemini-cli", "codex-cli", "anthropic-bedrock", "anthropic-vertex", "gemini-vertex"} {
		if ProviderEndpoint(id) == "" {
			t.Errorf("no endpoint for %s", id)
		}
	}
}

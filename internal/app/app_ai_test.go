package app

import "testing"

func TestGetAIProvidersVendorAndAccessMode(t *testing.T) {
	want := map[string][2]string{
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

	a := &App{aiManager: newAIManager(nil)}

	registered := a.aiManager.Registry().List()
	if len(registered) != len(want) {
		t.Errorf("registered providers %v, want exactly the keys of %v", registered, want)
	}

	providers := a.GetAIProviders()
	if len(providers) != len(registered) {
		t.Fatalf("GetAIProviders returned %d providers, want %d", len(providers), len(registered))
	}
	for _, p := range providers {
		exp, ok := want[p.ID]
		if !ok {
			t.Errorf("provider %q has no expected vendor/accessMode mapping", p.ID)
			continue
		}
		if p.Vendor != exp[0] || p.AccessMode != exp[1] {
			t.Errorf("provider %q: vendor/accessMode = %q/%q, want %q/%q", p.ID, p.Vendor, p.AccessMode, exp[0], exp[1])
		}
	}
}

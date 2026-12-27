package app

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"kubikles/pkg/ai"
	"kubikles/pkg/events"
	"kubikles/pkg/k8s"
	"kubikles/pkg/server"

	"github.com/zalando/go-keyring"
)

// countingLister is an available provider whose runtime model list counts calls.
type countingLister struct {
	*ai.MockProvider
	calls  *atomic.Int32
	models []ai.ModelInfo
}

func (p *countingLister) ListModels(context.Context) ([]ai.ModelInfo, error) {
	p.calls.Add(1)
	return p.models, nil
}

// newModelTestApp returns an App whose AI registry has one listing provider
// per ID, all available, and their call counters.
func newModelTestApp(t *testing.T, ids ...string) (*App, map[string]*atomic.Int32) {
	t.Helper()
	registry := ai.NewRegistry()
	counters := make(map[string]*atomic.Int32)
	for _, id := range ids {
		id := id
		calls := &atomic.Int32{}
		counters[id] = calls
		registry.Register(id, func() ai.Provider {
			mp := ai.NewMockProvider()
			mp.SetName(id)
			return &countingLister{MockProvider: mp, calls: calls, models: []ai.ModelInfo{
				{Name: "sonnet", Label: "Sonnet"}, {Name: "claude-x", Label: "Claude X"}, {Name: "a-model", Label: "A"},
			}}
		}, []ai.ModelInfo{{Name: "static"}})
	}
	mgr, err := ai.NewManagerWithRegistry(registry)
	if err != nil {
		t.Fatal(err)
	}
	return &App{aiManager: mgr}, counters
}

// isolateAPIKeyStorage keeps SaveAPIKey/ClearAPIKey away from the real keyring
// and the real fallback key files.
func isolateAPIKeyStorage(t *testing.T) {
	t.Helper()
	keyring.MockInit()
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("XDG_CONFIG_HOME", dir)
	t.Setenv("APPDATA", dir)
	t.Setenv("OPENAI_API_KEY", "")
}

func TestGetAIModels_CachedUntilAPIKeyChanges(t *testing.T) {
	isolateAPIKeyStorage(t)
	a, calls := newModelTestApp(t, "openai-api", "gemini-api")

	a.GetAIModels()
	a.GetAIModels()
	if calls["openai-api"].Load() != 1 {
		t.Fatalf("openai-api queried %d times within the cache period, want 1", calls["openai-api"].Load())
	}

	if err := a.SetAPIKey(ai.VendorOpenAI, "sk-new"); err != nil {
		t.Fatal(err)
	}
	a.GetAIModels()
	if calls["openai-api"].Load() != 2 {
		t.Fatalf("openai-api queried %d times after a new key, want 2", calls["openai-api"].Load())
	}
	if calls["gemini-api"].Load() != 1 {
		t.Fatalf("gemini-api queried %d times, want 1 (its key did not change)", calls["gemini-api"].Load())
	}

	if err := a.ClearAPIKey(ai.VendorOpenAI); err != nil {
		t.Fatal(err)
	}
	a.GetAIModels()
	if calls["openai-api"].Load() != 3 {
		t.Fatalf("openai-api queried %d times after clearing the key, want 3", calls["openai-api"].Load())
	}
}

func TestSetCloudConfig_InvalidatesOnlyOnChange(t *testing.T) {
	origVertex := ai.GetVertexConfig()
	origBedrock := ai.GetBedrockSettings()
	t.Cleanup(func() {
		ai.SetVertexConfig(origVertex.Project, origVertex.Region)
		ai.SetBedrockSettings(origBedrock)
	})
	ai.SetVertexConfig("p", "us-east5")
	ai.SetBedrockSettings(ai.BedrockSettings{Region: "us-east-1"})

	a, calls := newModelTestApp(t, "anthropic-vertex", "gemini-vertex", "anthropic-bedrock")
	a.GetAIModels()

	a.SetVertexConfig("p", "us-east5")    // unchanged
	a.SetAIBedrockConfig("us-east-1", "") // unchanged
	a.GetAIModels()
	for id, c := range calls {
		if c.Load() != 1 {
			t.Fatalf("%s queried %d times after unchanged settings, want 1", id, c.Load())
		}
	}

	a.SetVertexConfig("p2", "us-east5")
	a.SetAIBedrockConfig("eu-west-1", "")
	a.GetAIModels()
	for id, c := range calls {
		if c.Load() != 2 {
			t.Fatalf("%s queried %d times after a settings change, want 2", id, c.Load())
		}
	}
}

func TestGetAIModels_KeepsProviderListOrder(t *testing.T) {
	a, _ := newModelTestApp(t, "anthropic-api")
	opts := a.GetAIModels()
	var got []string
	for _, o := range opts {
		got = append(got, o.Value)
	}
	want := []string{"anthropic-api/sonnet", "anthropic-api/claude-x", "anthropic-api/a-model"}
	if len(got) != len(want) {
		t.Fatalf("options = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("options = %v, want %v (aliases first, list order kept)", got, want)
		}
	}
}

func TestDisabledAIPlugin(t *testing.T) {
	isolateAPIKeyStorage(t)
	a := &App{emitter: events.EmitterFunc(func(name string, _ ...any) {
		t.Errorf("disabled plugin emitted %s", name)
	})}
	a.plugins = loadPlugins(a, nil, filepath.Join(t.TempDir(), "plugins.json"), "ai", []bundledPlugin{aiPlugin})
	if a.aiManager != nil || len(a.plugins.hooks) != 0 || a.CheckAIProvider().Available {
		t.Fatal("disabled assistant started")
	}
	if len(a.GetAIProviders()) != 0 || len(a.GetAIModels()) != 0 || len(a.GetToolDiscovery().Tools) != 0 {
		t.Fatal("disabled assistant exposed discovery")
	}
	if a.StartAISession("") != "" || a.RestoreAISession("id", nil) != "" || a.ClearAISession("id") != "" ||
		a.SendAIMessage("id", "message", "", "", nil, nil, 0, "", "") {
		t.Fatal("disabled assistant accepted a session or message")
	}
	a.CancelAIRequest("id")
	a.CloseAISession("id")

	bedrock, vertex := ai.GetBedrockSettings(), ai.GetVertexConfig()
	a.SetAIBedrockConfig("test", "test")
	a.SetVertexConfig("test", "test")
	if ai.GetBedrockSettings() != bedrock || ai.GetVertexConfig() != vertex {
		t.Fatal("disabled assistant changed provider settings")
	}
	if err := a.SetAPIKey(ai.VendorOpenAI, "test-key"); err != errAIDisabled {
		t.Fatalf("SetAPIKey returned %v", err)
	}
	if _, err := a.GetAPIKeyStatus(ai.VendorOpenAI); err != errAIDisabled {
		t.Fatalf("GetAPIKeyStatus returned %v", err)
	}
	if err := a.ClearAPIKey(ai.VendorOpenAI); err != errAIDisabled {
		t.Fatalf("ClearAPIKey returned %v", err)
	}
}

func TestGetAIProvidersVendorAndAccessMode(t *testing.T) {
	isolateAPIKeyStorage(t)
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

	a := &App{ctx: context.Background()}
	a.plugins = loadPlugins(a, nil, filepath.Join(t.TempDir(), "plugins.json"), "", []bundledPlugin{aiPlugin})
	t.Cleanup(func() { a.shutdown(a.ctx) })
	if a.aiManager == nil || !slices.Contains(a.getDisconnectListeners(), server.DisconnectListener(a.aiManager)) {
		t.Fatal("AI plugin did not register its session manager")
	}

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

func TestSendAIMessageForwardsExtraKubeconfigs(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	paths := []string{filepath.Join(home, "first file"), filepath.Join(home, "second")}
	const config = `apiVersion: v1
kind: Config
contexts:
- name: secondary
  context: {cluster: test, user: test}
clusters:
- name: test
  cluster: {server: "http://127.0.0.1:1"}
users:
- name: test
  user: {}
`
	if err := os.WriteFile(paths[1], []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	client, err := k8s.NewClientForContext("secondary", paths)
	if err != nil {
		t.Fatal(err)
	}
	requests := make(chan ai.Request, 1)
	provider := ai.NewMockProvider()
	provider.SetSupportsSession(false)
	provider.SetSendMessageFunc(func(_ context.Context, req ai.Request, _ func(ai.StreamEvent)) error {
		requests <- req
		return nil
	})
	manager := ai.NewManager(provider)
	manager.SetEmitter(nil, context.Background())
	app := &App{k8sClient: client, aiManager: manager}
	session := manager.StartSession("")
	if app.SendAIMessage(session, "logs", "", "codex-cli/model", nil, nil, 0, "high", "another") {
		t.Fatal("reviewed context no longer matches")
	}
	if !app.SendAIMessage(session, "logs", "", "codex-cli/model", nil, nil, 0, "high", "secondary") {
		t.Fatal("send failed")
	}
	select {
	case req := <-requests:
		if req.K8sContext != "secondary" || !slices.Equal(req.ExtraKubeconfigPaths, paths) || req.CLIOption != "high" {
			t.Fatalf("wrong request: %+v", req)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no request")
	}
}

func TestAIProviderCheckIsScopedAndFresh(t *testing.T) {
	a, calls := newModelTestApp(t, "openai-api", "gemini-api")
	current := a.aiManager.ProviderName()
	for i := 0; i < 2; i++ {
		result := a.TestAIProvider("gemini-api", "sonnet")
		if result.Provider != "gemini-api" || !result.Available {
			t.Fatalf("unexpected result %+v", result)
		}
	}
	if calls["openai-api"].Load() != 0 || calls["gemini-api"].Load() != 2 || a.aiManager.ProviderName() != current {
		t.Fatal("test queried other providers, used the cache or changed the active provider")
	}
	if a.TestAIProvider("unknown", "auto").Available || (&App{}).TestAIProvider("gemini-api", "auto").Available {
		t.Fatal("unavailable provider passed")
	}
}

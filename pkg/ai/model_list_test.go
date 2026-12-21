package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/anthropics/anthropic-sdk-go/option"
)

// --- Registry: runtime lists, cache, fallback ---

// listerProvider is a MockProvider with a runtime model list.
type listerProvider struct {
	*MockProvider
	list func(ctx context.Context) ([]ModelInfo, error)
}

func (p *listerProvider) ListModels(ctx context.Context) ([]ModelInfo, error) {
	return p.list(ctx)
}

// fakeLister counts ListModels calls and returns a configurable result.
type fakeLister struct {
	calls     atomic.Int32
	available atomic.Bool
	mu        sync.Mutex
	models    []ModelInfo
	err       error
	block     bool // ignore the context and never return (until test end)
	release   chan struct{}
}

func newFakeLister(models ...ModelInfo) *fakeLister {
	f := &fakeLister{models: models, release: make(chan struct{})}
	f.available.Store(true)
	return f
}

func (f *fakeLister) set(models []ModelInfo, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.models, f.err = models, err
}

func (f *fakeLister) register(r *Registry, name string, static []ModelInfo) {
	r.Register(name, func() Provider {
		mp := NewMockProvider()
		mp.SetName(name)
		mp.SetAvailable(f.available.Load(), "")
		return &listerProvider{MockProvider: mp, list: func(ctx context.Context) ([]ModelInfo, error) {
			f.calls.Add(1)
			f.mu.Lock()
			block, models, err := f.block, f.models, f.err
			f.mu.Unlock()
			if block {
				<-f.release
				return nil, errors.New("released")
			}
			return models, err
		}}
	}, static)
}

var staticList = []ModelInfo{{Name: "static-a", Label: "Static A"}, {Name: "static-b", Label: "Static B"}}

func TestRegistryGetModels_RuntimeListReplacesStatic(t *testing.T) {
	r := NewRegistry()
	f := newFakeLister(ModelInfo{Name: "live-1", Label: "Live 1"}, ModelInfo{Name: "live-2"}, ModelInfo{Name: "live-1", Label: "dup"})
	f.register(r, "prov", staticList)
	registerMock(r, "plain", true) // no ModelLister: static (nil) list

	got := r.GetModels(context.Background())
	want := []ModelInfo{{Name: "live-1", Label: "Live 1"}, {Name: "live-2", Label: "live-2"}}
	if !reflect.DeepEqual(got["prov"], want) {
		t.Fatalf("prov models = %+v, want %+v", got["prov"], want)
	}
	if _, ok := got["plain"]; !ok {
		t.Fatal("provider without ModelLister missing from result")
	}
}

func TestRegistryGetModels_FailureFallsBackAndIsNotCached(t *testing.T) {
	r := NewRegistry()
	f := newFakeLister()
	f.set(nil, errors.New("boom"))
	f.register(r, "prov", staticList)

	if got := r.GetModels(context.Background())["prov"]; !reflect.DeepEqual(got, staticList) {
		t.Fatalf("on error got %+v, want static list", got)
	}
	f.set(nil, nil) // empty result
	if got := r.GetModels(context.Background())["prov"]; !reflect.DeepEqual(got, staticList) {
		t.Fatalf("on empty result got %+v, want static list", got)
	}
	if n := f.calls.Load(); n != 2 {
		t.Fatalf("ListModels calls = %d, want 2 (failures are not cached)", n)
	}
	f.set([]ModelInfo{{Name: "live"}}, nil)
	if got := r.GetModels(context.Background())["prov"]; len(got) != 1 || got[0].Name != "live" {
		t.Fatalf("after recovery got %+v, want runtime list", got)
	}
}

func TestRegistryGetModels_CachesForTTL(t *testing.T) {
	r := NewRegistry()
	now := time.Unix(1_700_000_000, 0)
	r.now = func() time.Time { return now }
	f := newFakeLister(ModelInfo{Name: "live"})
	f.register(r, "prov", staticList)

	r.GetModels(context.Background())
	now = now.Add(59 * time.Minute)
	got := r.GetModels(context.Background())["prov"]
	if n := f.calls.Load(); n != 1 {
		t.Fatalf("ListModels calls within the TTL = %d, want 1", n)
	}
	if len(got) != 1 || got[0].Name != "live" {
		t.Fatalf("cached models = %+v", got)
	}
	// Callers cannot change the cached list.
	got[0].Name = "mutated"
	if again := r.GetModels(context.Background())["prov"]; again[0].Name != "live" {
		t.Fatal("cached list was changed through a returned slice")
	}

	now = now.Add(2 * time.Minute) // past one hour
	r.GetModels(context.Background())
	if n := f.calls.Load(); n != 2 {
		t.Fatalf("ListModels calls after the TTL = %d, want 2", n)
	}
}

func TestRegistryInvalidateModels_RequeriesProvider(t *testing.T) {
	r := NewRegistry()
	f := newFakeLister(ModelInfo{Name: "old"})
	other := newFakeLister(ModelInfo{Name: "other"})
	f.register(r, "prov", staticList)
	other.register(r, "other", staticList)

	r.GetModels(context.Background())
	f.set([]ModelInfo{{Name: "new"}}, nil)
	r.InvalidateModels("prov")
	got := r.GetModels(context.Background())

	if got["prov"][0].Name != "new" || f.calls.Load() != 2 {
		t.Fatalf("after invalidation got %+v with %d calls, want a new query", got["prov"], f.calls.Load())
	}
	if other.calls.Load() != 1 {
		t.Fatalf("other provider queried %d times, want 1 (cache kept)", other.calls.Load())
	}
}

func TestRegistryInvalidateModels_DuringListDropsResult(t *testing.T) {
	r := NewRegistry()
	started := make(chan struct{})
	finish := make(chan struct{})
	var calls atomic.Int32
	r.Register("prov", func() Provider {
		return &listerProvider{MockProvider: NewMockProvider(), list: func(context.Context) ([]ModelInfo, error) {
			if calls.Add(1) == 1 {
				close(started)
				<-finish
			}
			return []ModelInfo{{Name: "live"}}, nil
		}}
	}, staticList)

	done := make(chan struct{})
	go func() { r.GetModels(context.Background()); close(done) }()
	<-started
	r.InvalidateModels("prov") // configuration changed while the list was in flight
	close(finish)
	<-done

	r.GetModels(context.Background())
	if n := calls.Load(); n != 2 {
		t.Fatalf("ListModels calls = %d, want 2 (stale result must not be cached)", n)
	}
}

func TestRegistryGetModels_UnavailableProviderNotQueried(t *testing.T) {
	r := NewRegistry()
	f := newFakeLister(ModelInfo{Name: "live"})
	f.available.Store(false)
	f.register(r, "prov", staticList)

	if got := r.GetModels(context.Background())["prov"]; !reflect.DeepEqual(got, staticList) {
		t.Fatalf("unavailable provider got %+v, want static list", got)
	}
	if n := f.calls.Load(); n != 0 {
		t.Fatalf("ListModels called %d times for an unavailable provider", n)
	}
}

func TestRegistryGetModels_HangingBackendsTimeOutInParallel(t *testing.T) {
	r := NewRegistry()
	r.listTimeout = 200 * time.Millisecond
	var listers []*fakeLister
	for i := 0; i < 5; i++ {
		f := newFakeLister()
		f.block = true // ignores the context entirely
		f.register(r, fmt.Sprintf("prov-%d", i), staticList)
		listers = append(listers, f)
	}
	t.Cleanup(func() {
		for _, f := range listers {
			close(f.release)
		}
	})

	start := time.Now()
	got := r.GetModels(context.Background())
	elapsed := time.Since(start)

	// Five serial timeouts would take 1s.
	if elapsed > 600*time.Millisecond {
		t.Fatalf("GetModels took %v with hanging backends, want about one timeout", elapsed)
	}
	for name, models := range got {
		if !reflect.DeepEqual(models, staticList) {
			t.Fatalf("%s: got %+v, want static list", name, models)
		}
	}
}

func TestRegistryDefaults(t *testing.T) {
	r := NewRegistry()
	if r.listTimeout != 5*time.Second || r.cacheTTL != time.Hour {
		t.Fatalf("defaults: timeout %v, TTL %v; want 5s and 1h", r.listTimeout, r.cacheTTL)
	}
}

// --- Provider listers ---

func TestIsOpenAIChatModel(t *testing.T) {
	chat := []string{"gpt-5.5", "gpt-5.4-mini", "gpt-4o", "o3", "o4-mini", "chatgpt-4o-latest"}
	notChat := []string{
		"text-embedding-3-large", "tts-1", "gpt-4o-mini-tts", "whisper-1", "gpt-4o-transcribe",
		"gpt-4o-audio-preview", "gpt-realtime", "gpt-image-1", "dall-e-3", "omni-moderation-latest",
		"gpt-4o-search-preview", "babbage-002", "davinci-002", "sora-2", "gpt-3.5-turbo-instruct",
		"computer-use-preview", "gpt-5-codex", "o3-deep-research",
	}
	for _, id := range chat {
		if !isOpenAIChatModel(id) {
			t.Errorf("isOpenAIChatModel(%q) = false, want true", id)
		}
	}
	for _, id := range notChat {
		if isOpenAIChatModel(id) {
			t.Errorf("isOpenAIChatModel(%q) = true, want false", id)
		}
	}
}

func TestOpenAIAPIProvider_ListModels(t *testing.T) {
	isolateKeyStorage(t, nil)
	t.Setenv("OPENAI_API_KEY", "sk-test-openai")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" || r.Header.Get("Authorization") != "Bearer sk-test-openai" {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		fmt.Fprint(w, `{"object":"list","data":[
			{"id":"gpt-5.4","created":100},
			{"id":"text-embedding-3-small","created":300},
			{"id":"gpt-5.5","created":200},
			{"id":"tts-1","created":50},
			{"id":"omni-moderation-latest","created":60}]}`)
	}))
	defer srv.Close()

	p := &OpenAIAPIProvider{baseURL: srv.URL + "/v1"}
	got, err := p.ListModels(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []ModelInfo{{Name: "gpt-5.5", Label: "gpt-5.5"}, {Name: "gpt-5.4", Label: "gpt-5.4"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
}

func TestOpenAIAPIProvider_ListModels_ErrorHasNoKey(t *testing.T) {
	isolateKeyStorage(t, nil)
	t.Setenv("OPENAI_API_KEY", "sk-secret-value")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, `{"error":{"message":"Incorrect API key provided: sk-secret-value"}}`, http.StatusUnauthorized)
	}))
	defer srv.Close()

	_, err := (&OpenAIAPIProvider{baseURL: srv.URL}).ListModels(context.Background())
	if err == nil || strings.Contains(err.Error(), "sk-secret") || !strings.Contains(err.Error(), "401") {
		t.Fatalf("err = %v, want HTTP 401 without the key", err)
	}
}

func TestDeepSeekAPIProvider_ListModels(t *testing.T) {
	isolateKeyStorage(t, nil)
	t.Setenv("DEEPSEEK_API_KEY", "sk-ds")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" || r.Header.Get("Authorization") != "Bearer sk-ds" {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		fmt.Fprint(w, `{"object":"list","data":[{"id":"deepseek-chat"},{"id":"deepseek-reasoner"}]}`)
	}))
	defer srv.Close()

	got, err := (&DeepSeekAPIProvider{baseURL: srv.URL}).ListModels(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []ModelInfo{{Name: "deepseek-chat", Label: "deepseek-chat"}, {Name: "deepseek-reasoner", Label: "deepseek-reasoner"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
}

func TestGeminiAPIProvider_ListModels(t *testing.T) {
	isolateKeyStorage(t, nil)
	t.Setenv("GEMINI_API_KEY", "gm-key")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1beta/models" || r.Header.Get("x-goog-api-key") != "gm-key" || r.URL.Query().Has("key") {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		if r.URL.Query().Get("pageToken") == "" {
			fmt.Fprint(w, `{"models":[
				{"name":"models/gemini-2.5-pro","displayName":"Gemini 2.5 Pro","supportedGenerationMethods":["generateContent","countTokens"]},
				{"name":"models/text-embedding-004","displayName":"Embedding","supportedGenerationMethods":["embedContent"]}],
				"nextPageToken":"p2"}`)
			return
		}
		fmt.Fprint(w, `{"models":[{"name":"models/gemini-flash-latest","displayName":"Gemini Flash Latest","supportedGenerationMethods":["generateContent"]}]}`)
	}))
	defer srv.Close()

	got, err := (&GeminiAPIProvider{baseURL: srv.URL + "/v1beta"}).ListModels(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []ModelInfo{{Name: "gemini-2.5-pro", Label: "Gemini 2.5 Pro"}, {Name: "gemini-flash-latest", Label: "Gemini Flash Latest"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
}

func TestAnthropicAPIProvider_ListModels_AliasesFirst(t *testing.T) {
	isolateKeyStorage(t, nil)
	t.Setenv("ANTHROPIC_API_KEY", "sk-ant-test")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" || r.Header.Get("x-api-key") != "sk-ant-test" {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"data":[
			{"id":"claude-sonnet-5","display_name":"Claude Sonnet 5","created_at":"2026-01-01T00:00:00Z","type":"model"},
			{"id":"claude-haiku-4-5-20251001","display_name":"Claude Haiku 4.5","created_at":"2025-10-01T00:00:00Z","type":"model"}],
			"has_more":false,"first_id":"claude-sonnet-5","last_id":"claude-haiku-4-5-20251001"}`)
	}))
	defer srv.Close()

	p := &AnthropicAPIProvider{extraOpts: []option.RequestOption{option.WithBaseURL(srv.URL)}}
	got, err := p.ListModels(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := append(append([]ModelInfo(nil), AnthropicModels...),
		ModelInfo{Name: "claude-sonnet-5", Label: "Claude Sonnet 5"},
		ModelInfo{Name: "claude-haiku-4-5-20251001", Label: "Claude Haiku 4.5"})
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	// A runtime-listed model ID is sent to the API unchanged.
	if m := mapModel("claude-haiku-4-5-20251001"); string(m) != "claude-haiku-4-5-20251001" {
		t.Fatalf("mapModel changed a full model ID to %q", m)
	}
}

func TestAnthropicAPIProvider_ListModels_ErrorHasNoKey(t *testing.T) {
	isolateKeyStorage(t, nil)
	t.Setenv("ANTHROPIC_API_KEY", "sk-ant-secret")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		fmt.Fprint(w, `{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key sk-ant-secret"}}`)
	}))
	defer srv.Close()

	p := &AnthropicAPIProvider{extraOpts: []option.RequestOption{option.WithBaseURL(srv.URL)}}
	_, err := p.ListModels(context.Background())
	if err == nil || strings.Contains(err.Error(), "sk-ant") || !strings.Contains(err.Error(), "401") {
		t.Fatalf("err = %v, want HTTP 401 without the key", err)
	}
}

func TestAnthropicBedrockProvider_ListModels(t *testing.T) {
	isolateAWSEnv(t)
	t.Setenv("AWS_ACCESS_KEY_ID", "AKIDTEST")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "secret")
	SetBedrockSettings(BedrockSettings{Region: "us-east-1"})

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/inference-profiles" || !strings.Contains(r.Header.Get("Authorization"), "AKIDTEST") {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"inferenceProfileSummaries":[
			{"inferenceProfileId":"us.anthropic.claude-sonnet-5","inferenceProfileName":"US Claude Sonnet 5","status":"ACTIVE","type":"SYSTEM_DEFINED","inferenceProfileArn":"arn:a","models":[]},
			{"inferenceProfileId":"us.meta.llama3-1-70b-instruct-v1:0","inferenceProfileName":"US Llama","status":"ACTIVE","type":"SYSTEM_DEFINED","inferenceProfileArn":"arn:b","models":[]},
			{"inferenceProfileId":"global.anthropic.claude-opus-4-8","inferenceProfileName":"Global Claude Opus 4.8","status":"ACTIVE","type":"SYSTEM_DEFINED","inferenceProfileArn":"arn:c","models":[]}]}`)
	}))
	defer srv.Close()

	p := &AnthropicBedrockProvider{controlBaseURL: srv.URL}
	got, err := p.ListModels(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := append(append([]ModelInfo(nil), AnthropicBedrockModels...),
		ModelInfo{Name: "us.anthropic.claude-sonnet-5", Label: "US Claude Sonnet 5"},
		ModelInfo{Name: "global.anthropic.claude-opus-4-8", Label: "Global Claude Opus 4.8"})
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	// Inference profile IDs are invoked unchanged.
	if m := mapBedrockModel("global.anthropic.claude-opus-4-8", "us-east-1"); string(m) != "global.anthropic.claude-opus-4-8" {
		t.Fatalf("mapBedrockModel changed a profile ID to %q", m)
	}
}

func TestCodexCLIProvider_ListModels(t *testing.T) {
	t.Setenv("CODEX_HOME", t.TempDir())
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell script as a fake codex binary")
	}
	dir := t.TempDir()
	envFile := filepath.Join(dir, "codex-home")
	script := filepath.Join(dir, "codex")
	catalog := `{"models":[
		{"slug":"gpt-b","display_name":"GPT B","visibility":"list","priority":2},
		{"slug":"hidden","display_name":"Hidden","visibility":"hide","priority":0},
		{"slug":"gpt-a","display_name":"GPT A","visibility":"list","priority":1}]}`
	body := "#!/bin/sh\n" +
		"[ \"$1 $2 $3\" = \"debug models --bundled\" ] || exit 3\n" +
		"printf '%s' \"$CODEX_HOME\" > " + envFile + "\n" +
		"cat <<'EOF'\n" + catalog + "\nEOF\n"
	if err := os.WriteFile(script, []byte(body), 0755); err != nil {
		t.Fatal(err)
	}

	p := &CodexCLIProvider{}
	p.initOnce.Do(func() { p.cliPath = script })
	got, err := p.ListModels(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []ModelInfo{{Name: "gpt-a", Label: "GPT A"}, {Name: "gpt-b", Label: "GPT B"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}

	home, err := os.ReadFile(envFile)
	if err != nil {
		t.Fatal(err)
	}
	if string(home) == "" || string(home) == os.Getenv("CODEX_HOME") {
		t.Fatalf("CODEX_HOME = %q, want a temporary directory", home)
	}
	if _, err := os.Stat(string(home)); !os.IsNotExist(err) {
		t.Fatalf("temporary CODEX_HOME %q was not removed", home)
	}
}

func TestWithAliasModels(t *testing.T) {
	if got := withAliasModels(AnthropicModels, nil); got != nil {
		t.Fatalf("no runtime models: got %+v, want nil (static fallback)", got)
	}
	got := withAliasModels(AnthropicModels, []ModelInfo{{Name: "sonnet", Label: "dup"}, {Name: "claude-x", Label: "X"}})
	if len(got) != 4 || got[0].Name != "sonnet" || got[0].Label != AnthropicModels[0].Label || got[3].Name != "claude-x" {
		b, _ := json.Marshal(got)
		t.Fatalf("got %s", b)
	}
}

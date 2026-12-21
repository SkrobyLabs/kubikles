package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"sort"
	"strings"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/option"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/bedrock"
	bedrocktypes "github.com/aws/aws-sdk-go-v2/service/bedrock/types"
	"github.com/aws/smithy-go"
)

// ModelLister is implemented by providers that can list their models at
// runtime, from the vendor backend or the installed CLI. Registry.GetModels
// calls it for available providers and falls back to the static list given to
// Register when it fails or returns nothing.
//
// Errors must not contain credentials: they are logged.
type ModelLister interface {
	ListModels(ctx context.Context) ([]ModelInfo, error)
}

// Compile-time checks: providers with a runtime model source.
var (
	_ ModelLister = (*AnthropicAPIProvider)(nil)
	_ ModelLister = (*AnthropicBedrockProvider)(nil)
	_ ModelLister = (*OpenAIAPIProvider)(nil)
	_ ModelLister = (*GeminiAPIProvider)(nil)
	_ ModelLister = (*DeepSeekAPIProvider)(nil)
	_ ModelLister = (*CodexCLIProvider)(nil)
)

// maxModelListBody caps the size of a model list response.
const maxModelListBody = 8 << 20

// cloneModels returns a copy of models, so cached and static lists cannot be
// changed by callers.
func cloneModels(models []ModelInfo) []ModelInfo {
	if models == nil {
		return nil
	}
	return append([]ModelInfo(nil), models...)
}

// dedupeModels drops entries with an empty or repeated Name, keeping the first.
func dedupeModels(models []ModelInfo) []ModelInfo {
	seen := make(map[string]bool, len(models))
	out := make([]ModelInfo, 0, len(models))
	for _, m := range models {
		if m.Name == "" || seen[m.Name] {
			continue
		}
		seen[m.Name] = true
		if m.Label == "" {
			m.Label = m.Name
		}
		out = append(out, m)
	}
	return out
}

// withAliasModels puts the stable aliases (sonnet/opus/haiku) before the
// runtime models. It returns nil when there are no runtime models, so the
// registry falls back to the static list.
func withAliasModels(aliases, runtime []ModelInfo) []ModelInfo {
	if len(runtime) == 0 {
		return nil
	}
	return dedupeModels(append(cloneModels(aliases), runtime...))
}

// getModelListJSON sends an authorized GET request and decodes the JSON body
// into out. Errors carry only the HTTP status, never the response body, which
// may echo parts of the credentials.
func getModelListJSON(ctx context.Context, endpoint string, authorize func(*http.Request) error, out interface{}) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	if err := authorize(req); err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		var urlErr *url.Error
		if errors.As(err, &urlErr) {
			return fmt.Errorf("model list request failed: %v", urlErr.Err)
		}
		return fmt.Errorf("model list request failed: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxModelListBody))
		return fmt.Errorf("model list request failed: HTTP %d", resp.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxModelListBody)).Decode(out); err != nil {
		return fmt.Errorf("decode model list: %v", err)
	}
	return nil
}

// --- Anthropic API: GET /v1/models ---

// ListModels returns the sonnet/opus/haiku aliases followed by the models of
// the Anthropic Models API, labeled with their display names.
func (p *AnthropicAPIProvider) ListModels(ctx context.Context) ([]ModelInfo, error) {
	apiKey := resolveAnthropicAPIKey()
	if apiKey == "" {
		return nil, fmt.Errorf("anthropic API key not configured")
	}
	opts := append([]option.RequestOption{option.WithAPIKey(apiKey), option.WithMaxRetries(0)}, p.extraOpts...)
	client := anthropic.NewClient(opts...)

	var models []ModelInfo
	pager := client.Models.ListAutoPaging(ctx, anthropic.ModelListParams{Limit: anthropic.Int(1000)})
	for pager.Next() {
		m := pager.Current()
		models = append(models, ModelInfo{Name: m.ID, Label: m.DisplayName})
	}
	if err := pager.Err(); err != nil {
		var apiErr *anthropic.Error
		if errors.As(err, &apiErr) {
			return nil, fmt.Errorf("anthropic models API: HTTP %d", apiErr.StatusCode)
		}
		return nil, fmt.Errorf("anthropic models API: %w", ctxErrOr(ctx, err))
	}
	return withAliasModels(AnthropicModels, models), nil
}

// ctxErrOr returns the context error when the context is done, else err. A
// timed-out SDK call then reports "context deadline exceeded" rather than a
// transport error that includes the request URL.
func ctxErrOr(ctx context.Context, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return err
}

// --- OpenAI-compatible APIs (OpenAI, DeepSeek): GET /models ---

type openAIModelList struct {
	Data []struct {
		ID      string `json:"id"`
		Created int64  `json:"created"`
	} `json:"data"`
}

// listOpenAICompatibleModels lists the models of an OpenAI-compatible API.
// keep filters model IDs (nil keeps all). Newest models come first; the label
// is the model ID.
func listOpenAICompatibleModels(ctx context.Context, baseURL, apiKey string, keep func(id string) bool) ([]ModelInfo, error) {
	var list openAIModelList
	endpoint := strings.TrimRight(baseURL, "/") + "/models"
	err := getModelListJSON(ctx, endpoint, func(r *http.Request) error {
		r.Header.Set("Authorization", "Bearer "+apiKey)
		return nil
	}, &list)
	if err != nil {
		return nil, err
	}
	data := list.Data
	sort.SliceStable(data, func(i, j int) bool { return data[i].Created > data[j].Created })
	var models []ModelInfo
	for _, m := range data {
		if keep != nil && !keep(m.ID) {
			continue
		}
		models = append(models, ModelInfo{Name: m.ID, Label: m.ID})
	}
	return models, nil
}

// openAINonChatMarkers are substrings of OpenAI model IDs that are not chat
// models usable with Chat Completions and tool calls: embedding, audio, TTS,
// transcription, image, moderation, realtime and similar special-purpose models.
var openAINonChatMarkers = []string{
	"embedding", "tts", "transcribe", "whisper", "audio", "realtime",
	"image", "dall-e", "sora", "moderation", "search", "computer-use",
	"instruct", "codex", "deep-research", "babbage", "davinci",
}

// isOpenAIChatModel reports whether an OpenAI model ID is a chat model.
func isOpenAIChatModel(id string) bool {
	id = strings.ToLower(id)
	chatFamily := strings.HasPrefix(id, "gpt-") || strings.HasPrefix(id, "chatgpt-") ||
		(len(id) > 1 && id[0] == 'o' && id[1] >= '0' && id[1] <= '9')
	if !chatFamily {
		return false
	}
	for _, marker := range openAINonChatMarkers {
		if strings.Contains(id, marker) {
			return false
		}
	}
	return true
}

// ListModels returns the chat models of the OpenAI Models API for the key.
func (p *OpenAIAPIProvider) ListModels(ctx context.Context) ([]ModelInfo, error) {
	apiKey, _ := ResolveAPIKey(VendorOpenAI)
	if apiKey == "" {
		return nil, fmt.Errorf("openAI API key not configured")
	}
	return listOpenAICompatibleModels(ctx, p.baseURL, apiKey, isOpenAIChatModel)
}

// ListModels returns all models of the DeepSeek Models API.
func (p *DeepSeekAPIProvider) ListModels(ctx context.Context) ([]ModelInfo, error) {
	apiKey, _ := ResolveAPIKey(VendorDeepSeek)
	if apiKey == "" {
		return nil, fmt.Errorf("deepSeek API key not configured")
	}
	return listOpenAICompatibleModels(ctx, p.baseURL, apiKey, nil)
}

// --- Gemini API: models.list ---

type geminiModelList struct {
	Models []struct {
		Name                       string   `json:"name"` // "models/gemini-2.5-pro"
		DisplayName                string   `json:"displayName"`
		SupportedGenerationMethods []string `json:"supportedGenerationMethods"`
	} `json:"models"`
	NextPageToken string `json:"nextPageToken"`
}

// geminiModelListMaxPages bounds pagination of models.list.
const geminiModelListMaxPages = 20

// ListModels returns the Gemini API models that support generateContent,
// labeled with their display names.
func (p *GeminiAPIProvider) ListModels(ctx context.Context) ([]ModelInfo, error) {
	apiKey, _ := ResolveAPIKey(VendorGemini)
	if apiKey == "" {
		return nil, fmt.Errorf("gemini API key not configured")
	}
	auth := geminiAPIKeyAuth(apiKey)
	base := strings.TrimRight(p.baseURL, "/") + "/models"

	var models []ModelInfo
	pageToken := ""
	for page := 0; page < geminiModelListMaxPages; page++ {
		q := url.Values{"pageSize": {"1000"}}
		if pageToken != "" {
			q.Set("pageToken", pageToken)
		}
		var list geminiModelList
		if err := getModelListJSON(ctx, base+"?"+q.Encode(), auth, &list); err != nil {
			return nil, err
		}
		for _, m := range list.Models {
			if !containsString(m.SupportedGenerationMethods, "generateContent") {
				continue
			}
			models = append(models, ModelInfo{Name: strings.TrimPrefix(m.Name, "models/"), Label: m.DisplayName})
		}
		if list.NextPageToken == "" {
			break
		}
		pageToken = list.NextPageToken
	}
	return models, nil
}

func containsString(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// --- Amazon Bedrock: ListInferenceProfiles ---

// ListModels returns the sonnet/opus/haiku aliases followed by the active
// Claude inference profiles of the configured region. Inference profile IDs
// contain a dot, so mapBedrockModel passes them through unchanged.
func (p *AnthropicBedrockProvider) ListModels(ctx context.Context) ([]ModelInfo, error) {
	s := GetBedrockSettings()
	if s.Region == "" {
		return nil, fmt.Errorf("AWS region not set for Amazon Bedrock")
	}
	cfg, err := bedrockAWSConfig(ctx, s)
	if err != nil {
		return nil, err
	}
	if cfg.Credentials == nil {
		// A Bedrock API key (AWS_BEARER_TOKEN_BEDROCK) alone does not sign
		// control-plane requests.
		return nil, fmt.Errorf("listing Bedrock inference profiles needs AWS credentials")
	}
	client := bedrock.NewFromConfig(cfg, func(o *bedrock.Options) {
		if p.controlBaseURL != "" {
			o.BaseEndpoint = aws.String(p.controlBaseURL)
		}
		o.RetryMaxAttempts = 1
	})

	var models []ModelInfo
	pager := bedrock.NewListInferenceProfilesPaginator(client, &bedrock.ListInferenceProfilesInput{MaxResults: aws.Int32(1000)})
	for pager.HasMorePages() {
		out, err := pager.NextPage(ctx)
		if err != nil {
			var apiErr smithy.APIError
			if errors.As(err, &apiErr) {
				return nil, fmt.Errorf("bedrock ListInferenceProfiles: %s", apiErr.ErrorCode())
			}
			return nil, fmt.Errorf("bedrock ListInferenceProfiles: %w", ctxErrOr(ctx, err))
		}
		for _, ip := range out.InferenceProfileSummaries {
			id := aws.ToString(ip.InferenceProfileId)
			if ip.Status != bedrocktypes.InferenceProfileStatusActive || !strings.Contains(id, "anthropic.claude") {
				continue
			}
			models = append(models, ModelInfo{Name: id, Label: aws.ToString(ip.InferenceProfileName)})
		}
	}
	return withAliasModels(AnthropicBedrockModels, models), nil
}

// --- Codex CLI: codex debug models --bundled ---

type codexModelCatalog struct {
	Models []struct {
		Slug        string `json:"slug"`
		DisplayName string `json:"display_name"`
		Visibility  string `json:"visibility"`
		Priority    int    `json:"priority"`
	} `json:"models"`
}

// ListModels returns the models the installed Codex CLI lists in its picker,
// from `codex debug models --bundled`. --bundled skips the online refresh,
// and CODEX_HOME points at an empty temporary directory, so the command
// neither reads nor writes the user's ~/.codex.
func (c *CodexCLIProvider) ListModels(ctx context.Context) ([]ModelInfo, error) {
	cliPath, err := c.resolveCLI()
	if err != nil {
		return nil, err
	}
	home, err := os.MkdirTemp("", "kubikles-codex-models-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(home)

	cmd := exec.CommandContext(ctx, cliPath, "debug", "models", "--bundled")
	cmd.Dir = home
	cmd.Env = append(os.Environ(), "CODEX_HOME="+home)
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("codex debug models: %w", ctxErrOr(ctx, err))
	}
	var catalog codexModelCatalog
	if err := json.Unmarshal(out, &catalog); err != nil {
		return nil, fmt.Errorf("decode codex model catalog: %v", err)
	}
	entries := catalog.Models
	sort.SliceStable(entries, func(i, j int) bool { return entries[i].Priority < entries[j].Priority })
	var models []ModelInfo
	for _, m := range entries {
		if m.Visibility != "" && m.Visibility != "list" {
			continue
		}
		models = append(models, ModelInfo{Name: m.Slug, Label: m.DisplayName})
	}
	return models, nil
}

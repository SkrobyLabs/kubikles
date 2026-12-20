package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws/protocol/eventstream"
)

// isolateAWSEnv points the AWS SDK at empty config files and clears every credential source
// that could leak in from the developer's machine or CI runner.
func isolateAWSEnv(t *testing.T) (configFile, credentialsFile string) {
	t.Helper()
	dir := t.TempDir()
	configFile = filepath.Join(dir, "config")
	credentialsFile = filepath.Join(dir, "credentials")
	for _, f := range []string{configFile, credentialsFile} {
		if err := os.WriteFile(f, nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("AWS_CONFIG_FILE", configFile)
	t.Setenv("AWS_SHARED_CREDENTIALS_FILE", credentialsFile)
	t.Setenv("AWS_EC2_METADATA_DISABLED", "true")
	for _, k := range []string{
		"AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN",
		"AWS_PROFILE", "AWS_DEFAULT_PROFILE", "AWS_REGION", "AWS_DEFAULT_REGION",
		"AWS_WEB_IDENTITY_TOKEN_FILE", "AWS_ROLE_ARN",
		"AWS_CONTAINER_CREDENTIALS_FULL_URI", "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
		"AWS_BEARER_TOKEN_BEDROCK",
	} {
		t.Setenv(k, "")
	}
	resetBedrockState(t)
	return configFile, credentialsFile
}

func resetBedrockState(t *testing.T) {
	t.Helper()
	clear := func() {
		SetBedrockSettings(BedrockSettings{})
		bedrockCache.mu.Lock()
		bedrockCache.checkedAt = time.Time{}
		bedrockCache.mu.Unlock()
	}
	clear()
	t.Cleanup(clear)
}

// writeProfile adds a profile with static keys to the isolated AWS files.
func writeProfile(t *testing.T, configFile, credentialsFile, profile, accessKey string) {
	t.Helper()
	cfg := "[profile " + profile + "]\nregion = eu-west-1\n"
	creds := "[" + profile + "]\naws_access_key_id = " + accessKey + "\naws_secret_access_key = secret\n"
	if err := os.WriteFile(configFile, []byte(cfg), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(credentialsFile, []byte(creds), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestMapBedrockModel(t *testing.T) {
	tests := []struct {
		name, region, want string
	}{
		{"sonnet", "us-east-1", "us.anthropic.claude-sonnet-5"},
		{"opus", "eu-central-1", "eu.anthropic.claude-opus-4-8"},
		{"haiku", "ap-southeast-1", "apac.anthropic.claude-haiku-4-5-20251001-v1:0"},
		{"haiku", "us-gov-west-1", "us-gov.anthropic.claude-haiku-4-5-20251001-v1:0"},
		{"sonnet", "ca-central-1", "global.anthropic.claude-sonnet-5"},
		{"claude-opus-4-7", "us-west-2", "us.anthropic.claude-opus-4-7"},
		// Bedrock IDs, inference profiles and ARNs pass through.
		{"anthropic.claude-sonnet-4-5-20250929-v1:0", "us-east-1", "anthropic.claude-sonnet-4-5-20250929-v1:0"},
		{"eu.anthropic.claude-sonnet-5", "us-east-1", "eu.anthropic.claude-sonnet-5"},
		{"arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc", "us-east-1", "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc"},
	}
	for _, tt := range tests {
		if got := string(mapBedrockModel(tt.name, tt.region)); got != tt.want {
			t.Errorf("mapBedrockModel(%q, %q) = %q, want %q", tt.name, tt.region, got, tt.want)
		}
	}
}

func TestLookupPricing_BedrockIDs(t *testing.T) {
	if got := lookupPricing("us.anthropic.claude-opus-4-8"); got != pricingTable["claude-opus"] {
		t.Errorf("expected Opus pricing for Bedrock Opus ID, got %+v", got)
	}
	if got := lookupPricing("global.anthropic.claude-haiku-4-5-20251001-v1:0"); got != pricingTable["claude-haiku"] {
		t.Errorf("expected Haiku pricing for Bedrock Haiku ID, got %+v", got)
	}
}

func TestAnthropicBedrockProvider_IsAvailable_NoRegion(t *testing.T) {
	isolateAWSEnv(t)
	t.Setenv("AWS_ACCESS_KEY_ID", "AKIDENV")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "secret")

	avail, status := NewAnthropicBedrockProvider(nil).IsAvailable()
	if avail {
		t.Fatal("expected unavailable without a region")
	}
	if !strings.Contains(status, "region") {
		t.Errorf("status should name the missing region, got %q", status)
	}
}

func TestAnthropicBedrockProvider_IsAvailable_NoCredentials(t *testing.T) {
	isolateAWSEnv(t)
	SetBedrockSettings(BedrockSettings{Region: "us-east-1"})

	avail, status := NewAnthropicBedrockProvider(nil).IsAvailable()
	if avail {
		t.Fatal("expected unavailable without AWS credentials")
	}
	if !strings.Contains(status, "AWS credentials") {
		t.Errorf("status should name the missing credentials, got %q", status)
	}
}

func TestBedrockAWSConfig_CancelledLookupNotCached(t *testing.T) {
	isolateAWSEnv(t)
	t.Setenv("AWS_ACCESS_KEY_ID", "AKIDENV")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "secret")
	s := BedrockSettings{Region: "us-east-1"}
	SetBedrockSettings(s)

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, _ = bedrockAWSConfig(ctx, s)

	bedrockCache.mu.Lock()
	cached := !bedrockCache.checkedAt.IsZero()
	bedrockCache.mu.Unlock()
	if cached {
		t.Fatal("a lookup with a cancelled context must not be cached")
	}
	if avail, status := NewAnthropicBedrockProvider(nil).IsAvailable(); !avail {
		t.Fatalf("a cancelled lookup must not be cached as unavailable, got %q", status)
	}
}

func TestAnthropicBedrockProvider_IsAvailable_EnvCredentials(t *testing.T) {
	isolateAWSEnv(t)
	t.Setenv("AWS_ACCESS_KEY_ID", "AKIDENV")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "secret")
	SetBedrockSettings(BedrockSettings{Region: "us-east-1"})

	if avail, status := NewAnthropicBedrockProvider(nil).IsAvailable(); !avail {
		t.Fatalf("expected available with env credentials, got %q", status)
	}
}

func TestAnthropicBedrockProvider_IsAvailable_BearerToken(t *testing.T) {
	isolateAWSEnv(t)
	t.Setenv("AWS_BEARER_TOKEN_BEDROCK", "token")
	SetBedrockSettings(BedrockSettings{Region: "us-east-1"})

	if avail, status := NewAnthropicBedrockProvider(nil).IsAvailable(); !avail {
		t.Fatalf("expected available with a Bedrock API key, got %q", status)
	}
}

func TestAnthropicBedrockProvider_IsAvailable_BearerTokenOverridesProfile(t *testing.T) {
	configFile, credentialsFile := isolateAWSEnv(t)
	writeProfile(t, configFile, credentialsFile, "kb", "AKIDPROFILE")
	t.Setenv("AWS_BEARER_TOKEN_BEDROCK", "token")
	SetBedrockSettings(BedrockSettings{Region: "us-east-1", Profile: "kb"})

	avail, status := NewAnthropicBedrockProvider(nil).IsAvailable()
	if !avail {
		t.Fatalf("expected available with a Bedrock API key, got %q", status)
	}
	if !strings.Contains(status, "AWS_BEARER_TOKEN_BEDROCK") || strings.Contains(status, `"kb"`) {
		t.Errorf("status should name the bearer token, not the unused profile, got %q", status)
	}
}

func TestAnthropicBedrockProvider_IsAvailable_Profile(t *testing.T) {
	configFile, credentialsFile := isolateAWSEnv(t)
	writeProfile(t, configFile, credentialsFile, "kb", "AKIDPROFILE")
	SetBedrockSettings(BedrockSettings{Region: "us-east-1", Profile: "kb"})

	avail, status := NewAnthropicBedrockProvider(nil).IsAvailable()
	if !avail {
		t.Fatalf("expected available with profile credentials, got %q", status)
	}
	if !strings.Contains(status, `"kb"`) {
		t.Errorf("status should name the profile, got %q", status)
	}
}

func TestAnthropicBedrockProvider_IsAvailable_UnknownProfile(t *testing.T) {
	isolateAWSEnv(t)
	SetBedrockSettings(BedrockSettings{Region: "us-east-1", Profile: "missing"})

	avail, status := NewAnthropicBedrockProvider(nil).IsAvailable()
	if avail {
		t.Fatal("expected unavailable for an unknown profile")
	}
	if !strings.Contains(status, `"missing"`) {
		t.Errorf("status should name the profile, got %q", status)
	}
}

// bedrockStream encodes Messages API stream events as a Bedrock event stream.
func bedrockStream(t *testing.T, events ...string) []byte {
	t.Helper()
	var buf bytes.Buffer
	enc := eventstream.NewEncoder()
	for _, e := range events {
		payload, _ := json.Marshal(map[string]string{"bytes": base64.StdEncoding.EncodeToString([]byte(e))})
		msg := eventstream.Message{Payload: payload}
		msg.Headers.Set(":message-type", eventstream.StringValue("event"))
		msg.Headers.Set(":event-type", eventstream.StringValue("chunk"))
		msg.Headers.Set(":content-type", eventstream.StringValue("application/json"))
		if err := enc.Encode(&buf, msg); err != nil {
			t.Fatal(err)
		}
	}
	return buf.Bytes()
}

func TestAnthropicBedrockProvider_SendMessage_ToolLoopWithProfile(t *testing.T) {
	configFile, credentialsFile := isolateAWSEnv(t)
	writeProfile(t, configFile, credentialsFile, "kb", "AKIDPROFILE")
	// Env keys must not win over the configured profile.
	t.Setenv("AWS_ACCESS_KEY_ID", "AKIDENV")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "secret")
	SetBedrockSettings(BedrockSettings{Region: "us-east-1", Profile: "kb"})

	toolTurn := bedrockStream(t,
		`{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"m","content":[],"stop_reason":null,"usage":{"input_tokens":10,"output_tokens":0}}}`,
		`{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"get_pod_logs","input":{}}}`,
		`{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"namespace\":\"default\",\"pod\":\"web\"}"}}`,
		`{"type":"content_block_stop","index":0}`,
		`{"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":5}}`,
		`{"type":"message_stop"}`,
	)
	answerTurn := bedrockStream(t,
		`{"type":"message_start","message":{"id":"msg_2","type":"message","role":"assistant","model":"m","content":[],"stop_reason":null,"usage":{"input_tokens":20,"output_tokens":0}}}`,
		`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`,
		`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"The pod logs show a crash."}}`,
		`{"type":"content_block_stop","index":0}`,
		`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}`,
		`{"type":"message_stop"}`,
	)

	var mu sync.Mutex
	var calls int
	var failures []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		calls++
		call := calls
		if want := "/model/us.anthropic.claude-sonnet-5/invoke-with-response-stream"; r.URL.Path != want {
			failures = append(failures, "path "+r.URL.Path+", want "+want)
		}
		if auth := r.Header.Get("Authorization"); !strings.Contains(auth, "Credential=AKIDPROFILE/") || !strings.Contains(auth, "/us-east-1/bedrock/") {
			failures = append(failures, "request not signed with profile credentials for bedrock in us-east-1: "+auth)
		}
		if call == 2 && !strings.Contains(string(body), `"tool_use_id":"toolu_1"`) {
			failures = append(failures, "second request does not carry the tool result: "+string(body))
		}
		mu.Unlock()

		w.Header().Set("Content-Type", "application/vnd.amazon.eventstream")
		if call == 1 {
			_, _ = w.Write(toolTurn)
		} else {
			_, _ = w.Write(answerTurn)
		}
	}))
	defer srv.Close()

	p := NewAnthropicBedrockProvider(nil)
	p.baseURL = srv.URL

	var events []StreamEvent
	err := p.SendMessage(context.Background(), Request{
		Message:      "Why is pod web crashing?",
		Model:        "sonnet",
		AllowedTools: []string{"get_pod_logs"},
	}, func(e StreamEvent) { events = append(events, e) })
	if err != nil {
		t.Fatalf("SendMessage: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	for _, f := range failures {
		t.Error(f)
	}
	if calls != 2 {
		t.Fatalf("expected 2 Bedrock calls (tool turn + answer), got %d", calls)
	}

	var types []string
	var text string
	for _, e := range events {
		types = append(types, e.Type)
		if e.Type == "text" {
			text += e.Content
		}
		if e.Type == "tool_use" && (e.ToolName != "get_pod_logs" || e.ToolID != "toolu_1") {
			t.Errorf("unexpected tool_use event %+v", e)
		}
	}
	if got, want := strings.Join(types, ","), "tool_use,tool_result,text,done"; got != want {
		t.Errorf("event types = %s, want %s", got, want)
	}
	if text != "The pod logs show a crash." {
		t.Errorf("text = %q", text)
	}
	if done := events[len(events)-1]; done.Usage == nil || done.Usage.InputTokens != 30 {
		t.Errorf("expected accumulated usage on done, got %+v", done.Usage)
	}
}

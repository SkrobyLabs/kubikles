package ai

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/option"
	"golang.org/x/oauth2"
	"golang.org/x/oauth2/google"
)

// withVertexTestState sets the Vertex config and credentials lookup for one test.
func withVertexTestState(t *testing.T, project, region string, creds *google.Credentials, credsErr error) {
	t.Helper()
	prevCfg := GetVertexConfig()
	prevFind := findGoogleCredentials
	SetVertexConfig(project, region)
	findGoogleCredentials = func(context.Context, ...string) (*google.Credentials, error) {
		return creds, credsErr
	}
	resetVertexCredentialsCache()
	t.Cleanup(func() {
		SetVertexConfig(prevCfg.Project, prevCfg.Region)
		findGoogleCredentials = prevFind
		resetVertexCredentialsCache()
	})
}

func testGoogleCredentials() *google.Credentials {
	return &google.Credentials{
		ProjectID:   "test-project",
		TokenSource: oauth2.StaticTokenSource(&oauth2.Token{AccessToken: "test-token"}),
	}
}

func TestMapVertexModel(t *testing.T) {
	tests := []struct {
		input string
		want  anthropic.Model
	}{
		{"sonnet", "claude-sonnet-5"},
		{"opus", "claude-opus-4-8"},
		{"haiku", "claude-haiku-4-5@20251001"},
		{"claude-sonnet-4-5@20250929", "claude-sonnet-4-5@20250929"},
	}
	for _, tt := range tests {
		if got := mapVertexModel(tt.input); got != tt.want {
			t.Errorf("mapVertexModel(%q) = %q, want %q", tt.input, got, tt.want)
		}
	}
}

func TestAnthropicVertexProvider_IsAvailable(t *testing.T) {
	creds := testGoogleCredentials()
	tests := []struct {
		name      string
		project   string
		region    string
		credsErr  error
		wantAvail bool
		wantIn    []string
		wantNotIn []string
	}{
		{name: "missing project", region: "us-east5", wantIn: []string{"project"}, wantNotIn: []string{"region"}},
		{name: "missing region", project: "p", wantIn: []string{"region"}, wantNotIn: []string{"project ("}},
		{name: "missing both", wantIn: []string{"project", "region"}},
		{name: "no credentials", project: "p", region: "us-east5", credsErr: errors.New("could not find default credentials"), wantIn: []string{"credentials"}},
		{name: "available", project: "p", region: "us-east5", wantAvail: true, wantIn: []string{"p", "us-east5"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := creds
			if tt.credsErr != nil {
				c = nil
			}
			withVertexTestState(t, tt.project, tt.region, c, tt.credsErr)
			avail, status := NewAnthropicVertexProvider(nil).IsAvailable()
			if avail != tt.wantAvail {
				t.Fatalf("available = %v, want %v (status %q)", avail, tt.wantAvail, status)
			}
			for _, s := range tt.wantIn {
				if !strings.Contains(status, s) {
					t.Errorf("status %q does not mention %q", status, s)
				}
			}
			for _, s := range tt.wantNotIn {
				if strings.Contains(status, s) {
					t.Errorf("status %q should not mention %q", status, s)
				}
			}
		})
	}
}

func TestAnthropicVertexProvider_IsAvailable_CachesCredentialLookup(t *testing.T) {
	withVertexTestState(t, "p", "us-east5", testGoogleCredentials(), nil)
	calls := 0
	findGoogleCredentials = func(context.Context, ...string) (*google.Credentials, error) {
		calls++
		return testGoogleCredentials(), nil
	}
	p := NewAnthropicVertexProvider(nil)
	p.IsAvailable()
	p.IsAvailable()
	if calls != 1 {
		t.Errorf("credential lookups = %d, want 1", calls)
	}
}

// The credentials token source keeps the lookup context for token refreshes,
// and the credentials are cached past the caller, so the lookup must not use a
// context that is canceled when IsAvailable or SendMessage returns.
func TestAnthropicVertexProvider_CredentialLookupContextOutlivesCaller(t *testing.T) {
	withVertexTestState(t, "p", "us-east5", testGoogleCredentials(), nil)
	var lookupCtx context.Context
	findGoogleCredentials = func(ctx context.Context, _ ...string) (*google.Credentials, error) {
		lookupCtx = ctx
		return testGoogleCredentials(), nil
	}
	if avail, status := NewAnthropicVertexProvider(nil).IsAvailable(); !avail {
		t.Fatalf("IsAvailable = false (%s)", status)
	}
	if lookupCtx == nil {
		t.Fatal("credentials were not looked up")
	}
	if err := lookupCtx.Err(); err != nil {
		t.Errorf("lookup context is done after IsAvailable returned: %v", err)
	}
}

func TestAnthropicVertexProvider_SendMessage_RequiresConfig(t *testing.T) {
	withVertexTestState(t, "", "", testGoogleCredentials(), nil)
	err := NewAnthropicVertexProvider(nil).SendMessage(context.Background(), Request{Message: "hi"}, func(StreamEvent) {})
	if err == nil || !strings.Contains(err.Error(), "project and region") {
		t.Fatalf("err = %v, want project/region error", err)
	}
}

// sseEvents renders Messages API streaming events as server-sent events.
func sseEvents(events ...string) string {
	var b strings.Builder
	for _, e := range events {
		typ := e[strings.Index(e, `"type":"`)+8:]
		typ = typ[:strings.Index(typ, `"`)]
		fmt.Fprintf(&b, "event: %s\ndata: %s\n\n", typ, e)
	}
	return b.String()
}

// TestAnthropicVertexProvider_SendMessage_ToolLoop runs a two-turn exchange
// against a fake Vertex AI endpoint: the model asks for get_pod_logs, the
// provider runs the tool and sends its result back, and the model answers.
func TestAnthropicVertexProvider_SendMessage_ToolLoop(t *testing.T) {
	withVertexTestState(t, "my-project", "us-east5", testGoogleCredentials(), nil)

	var mu sync.Mutex
	var paths, auths, bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		paths = append(paths, r.URL.Path)
		auths = append(auths, r.Header.Get("Authorization"))
		bodies = append(bodies, string(body))
		turn := len(paths)
		mu.Unlock()

		w.Header().Set("Content-Type", "text/event-stream")
		if turn == 1 {
			io.WriteString(w, sseEvents(
				`{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-sonnet-5","content":[],"stop_reason":null,"usage":{"input_tokens":10,"output_tokens":1}}}`,
				`{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"get_pod_logs","input":{}}}`,
				`{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"namespace\":\"default\",\"pod\":\"web-1\"}"}}`,
				`{"type":"content_block_stop","index":0}`,
				`{"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":5}}`,
				`{"type":"message_stop"}`,
			))
			return
		}
		io.WriteString(w, sseEvents(
			`{"type":"message_start","message":{"id":"msg_2","type":"message","role":"assistant","model":"claude-sonnet-5","content":[],"stop_reason":null,"usage":{"input_tokens":20,"output_tokens":1}}}`,
			`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`,
			`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"The logs could not be read."}}`,
			`{"type":"content_block_stop","index":0}`,
			`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}`,
			`{"type":"message_stop"}`,
		))
	}))
	defer srv.Close()

	p := NewAnthropicVertexProvider(nil)
	p.extraOpts = []option.RequestOption{option.WithBaseURL(srv.URL + "/")}

	var events []StreamEvent
	err := p.SendMessage(context.Background(), Request{
		Message:      "Why is web-1 crashing?",
		Model:        "sonnet",
		AllowedTools: []string{"get_pod_logs"},
	}, func(e StreamEvent) { events = append(events, e) })
	if err != nil {
		t.Fatalf("SendMessage: %v", err)
	}

	if len(paths) != 2 {
		t.Fatalf("requests = %d, want 2", len(paths))
	}
	wantPath := "/v1/projects/my-project/locations/us-east5/publishers/anthropic/models/claude-sonnet-5:streamRawPredict"
	for i, path := range paths {
		if path != wantPath {
			t.Errorf("request %d path = %q, want %q", i+1, path, wantPath)
		}
		if auths[i] != "Bearer test-token" {
			t.Errorf("request %d Authorization = %q, want ADC bearer token", i+1, auths[i])
		}
	}
	if !strings.Contains(bodies[0], `"anthropic_version":"vertex-2023-10-16"`) {
		t.Errorf("first request body lacks Vertex anthropic_version: %s", bodies[0])
	}
	if !strings.Contains(bodies[1], `"tool_use_id":"toolu_1"`) {
		t.Errorf("second request does not carry the tool result: %s", bodies[1])
	}

	var types []string
	for _, e := range events {
		types = append(types, e.Type)
	}
	if got := strings.Join(types, ","); got != "tool_use,tool_result,text,done" {
		t.Errorf("event types = %s, want tool_use,tool_result,text,done", got)
	}
	if events[0].ToolName != "get_pod_logs" || events[0].ToolID != "toolu_1" {
		t.Errorf("tool_use event = %+v", events[0])
	}
	if events[1].ToolID != "toolu_1" {
		t.Errorf("tool_result event = %+v", events[1])
	}
	done := events[len(events)-1]
	if done.Usage == nil || done.Usage.InputTokens != 30 {
		t.Errorf("done usage = %+v, want 30 input tokens", done.Usage)
	}
}

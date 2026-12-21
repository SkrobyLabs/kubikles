package ai

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"golang.org/x/oauth2"
)

func TestGeminiVertexProvider_IsAvailable(t *testing.T) {
	tests := []struct {
		name      string
		project   string
		region    string
		credsErr  error
		wantAvail bool
		wantIn    []string
		wantNotIn []string
	}{
		{name: "missing project", region: "us-central1", wantIn: []string{"project"}, wantNotIn: []string{"region"}},
		{name: "missing region", project: "p", wantIn: []string{"region"}, wantNotIn: []string{"project ("}},
		{name: "missing both", wantIn: []string{"project", "region"}},
		{name: "no credentials", project: "p", region: "us-central1", credsErr: errors.New("could not find default credentials"), wantIn: []string{"credentials"}},
		{name: "available", project: "p", region: "us-central1", wantAvail: true, wantIn: []string{"p", "us-central1"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			creds := testGoogleCredentials()
			if tt.credsErr != nil {
				creds = nil
			}
			withVertexTestState(t, tt.project, tt.region, creds, tt.credsErr)
			avail, status := NewGeminiVertexProvider(nil).IsAvailable()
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

func TestGeminiVertexProvider_SendMessage_RequiresConfig(t *testing.T) {
	withVertexTestState(t, "", "", testGoogleCredentials(), nil)
	err := NewGeminiVertexProvider(nil).SendMessage(context.Background(), Request{Message: "hi"}, func(StreamEvent) {})
	if err == nil || !strings.Contains(err.Error(), "project and region") {
		t.Fatalf("err = %v, want project/region error", err)
	}
}

func TestGeminiVertexProvider_SendMessage_RequiresCredentials(t *testing.T) {
	withVertexTestState(t, "p", "us-central1", nil, errors.New("no ADC"))
	err := NewGeminiVertexProvider(nil).SendMessage(context.Background(), Request{Message: "hi"}, func(StreamEvent) {})
	if err == nil || !strings.Contains(err.Error(), "credentials") {
		t.Fatalf("err = %v, want credentials error", err)
	}
}

func TestGeminiVertexBaseURL(t *testing.T) {
	tests := []struct {
		region string
		want   string
	}{
		{"us-central1", "https://us-central1-aiplatform.googleapis.com/v1/projects/my-proj/locations/us-central1/publishers/google"},
		{"global", "https://aiplatform.googleapis.com/v1/projects/my-proj/locations/global/publishers/google"},
	}
	for _, tt := range tests {
		if got := geminiVertexBaseURL("", VertexConfig{Project: "my-proj", Region: tt.region}); got != tt.want {
			t.Errorf("region %s: got %q, want %q", tt.region, got, tt.want)
		}
	}
}

// TestGeminiVertexProvider_SendMessage_ToolLoop runs a two-turn exchange
// against a fake Vertex AI endpoint: the model asks for get_pod_logs, the
// provider runs the tool and sends its result back, and the model answers.
func TestGeminiVertexProvider_SendMessage_ToolLoop(t *testing.T) {
	withVertexTestState(t, "my-project", "europe-west4", testGoogleCredentials(), nil)

	callChunk := `{"candidates":[{"content":{"role":"model","parts":[` +
		`{"functionCall":{"name":"get_pod_logs","args":{"namespace":"default","pod":"web-1"}}}` +
		`]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":5}}`
	f := &fakeGemini{replies: [][]string{{callChunk}, {geminiText("The logs could not be read."), geminiFinal(20, 0, 7, 0)}}}
	var mu sync.Mutex
	var auths []string
	inner := f.handler(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		auths = append(auths, r.Header.Get("Authorization"))
		mu.Unlock()
		inner(w, r)
	}))
	defer srv.Close()

	p := NewGeminiVertexProvider(nil)
	p.endpoint = srv.URL
	var events []StreamEvent
	err := p.SendMessage(context.Background(), Request{
		Message:      "Why is web-1 crashing?",
		Model:        "gemini-2.5-pro",
		AllowedTools: []string{"get_pod_logs"},
	}, func(e StreamEvent) { events = append(events, e) })
	if err != nil {
		t.Fatalf("SendMessage: %v", err)
	}

	if len(f.paths) != 2 {
		t.Fatalf("requests = %d, want 2", len(f.paths))
	}
	wantPath := "/v1/projects/my-project/locations/europe-west4/publishers/google/models/gemini-2.5-pro:streamGenerateContent?alt=sse"
	for i, path := range f.paths {
		if path != wantPath {
			t.Errorf("request %d path = %q, want %q", i+1, path, wantPath)
		}
		if auths[i] != "Bearer test-token" {
			t.Errorf("request %d Authorization = %q, want ADC bearer token", i+1, auths[i])
		}
		if f.keys[i] != "" {
			t.Errorf("request %d sent an API key header", i+1)
		}
	}
	follow := f.requests[1].Contents
	if len(follow) != 3 || follow[2].Parts[0].FunctionResponse == nil ||
		follow[2].Parts[0].FunctionResponse.Name != "get_pod_logs" {
		t.Errorf("second request does not carry the tool result: %+v", follow)
	}

	if got := eventTypes(events); got != "tool_use,tool_result,text,done" {
		t.Fatalf("event types = %s, want tool_use,tool_result,text,done", got)
	}
	if events[0].ToolName != "get_pod_logs" {
		t.Errorf("tool_use event = %+v", events[0])
	}
	if events[2].Content != "The logs could not be read." {
		t.Errorf("text event = %+v", events[2])
	}
	if u := events[3].Usage; u == nil || u.InputTokens != 30 || u.OutputTokens != 12 {
		t.Errorf("done usage = %+v, want 30 input and 12 output tokens", u)
	}
}

func TestGeminiVertexProvider_TokenError(t *testing.T) {
	creds := testGoogleCredentials()
	creds.TokenSource = failingTokenSource{}
	withVertexTestState(t, "p", "us-central1", creds, nil)
	p := NewGeminiVertexProvider(nil)
	p.endpoint = "http://127.0.0.1:0" // never reached: auth fails first
	err := p.SendMessage(context.Background(), Request{Message: "hi", Model: "gemini-2.5-pro"}, func(StreamEvent) {})
	if err == nil || !strings.Contains(err.Error(), "access token") {
		t.Fatalf("err = %v, want access token error", err)
	}
}

type failingTokenSource struct{}

func (failingTokenSource) Token() (*oauth2.Token, error) { return nil, fmt.Errorf("refresh failed") }

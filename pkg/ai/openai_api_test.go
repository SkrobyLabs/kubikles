package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeOpenAI serves scripted SSE responses, one per request, and records requests.
type fakeOpenAI struct {
	mu       sync.Mutex
	requests []openAIChatRequest
	auth     []string
	replies  [][]string // SSE data payloads per request ("[DONE]" appended automatically)
}

func (f *fakeOpenAI) handler(t *testing.T) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/chat/completions" {
			t.Errorf("unexpected path %q", r.URL.Path)
		}
		var req openAIChatRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Errorf("decode request: %v", err)
		}
		f.mu.Lock()
		n := len(f.requests)
		f.requests = append(f.requests, req)
		f.auth = append(f.auth, r.Header.Get("Authorization"))
		f.mu.Unlock()
		if n >= len(f.replies) {
			t.Errorf("unexpected request #%d", n+1)
			http.Error(w, "no more replies", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, data := range f.replies[n] {
			fmt.Fprintf(w, "data: %s\n\n", data)
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}
}

func textChunk(s string) string {
	b, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": s}}}})
	return string(b)
}

func usageChunk(prompt, cached, completion int) string {
	return fmt.Sprintf(`{"choices":[],"usage":{"prompt_tokens":%d,"completion_tokens":%d,"prompt_tokens_details":{"cached_tokens":%d}}}`, prompt, completion, cached)
}

func runFakeLoop(t *testing.T, f *fakeOpenAI, req Request, pricing func(string) (modelPricing, bool)) ([]StreamEvent, error) {
	t.Helper()
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	if pricing == nil {
		pricing = lookupOpenAIPricing
	}
	var events []StreamEvent
	err := runOpenAIToolLoop(context.Background(), newOpenAIClient(srv.URL+"/", "sk-test"), nil, req, req.Model, "openAI API", pricing, func(e StreamEvent) {
		events = append(events, e)
	})
	return events, err
}

func TestOpenAIToolLoop_StreamsTextAndReportsUsage(t *testing.T) {
	f := &fakeOpenAI{replies: [][]string{{textChunk("Hel"), textChunk("lo"), usageChunk(1000, 200, 50)}}}
	events, err := runFakeLoop(t, f, Request{Message: "hi", SystemPrompt: "sys", Model: "gpt-5",
		History: []Message{{Role: "user", Content: "q"}, {Role: "assistant", Content: "a"}}}, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(events) != 3 || events[0].Content != "Hel" || events[1].Content != "lo" || events[2].Type != "done" {
		t.Fatalf("unexpected events: %+v", events)
	}
	u := events[2].Usage
	if u.InputTokens != 800 || u.CacheReadTokens != 200 || u.OutputTokens != 50 {
		t.Errorf("unexpected usage: %+v", u)
	}
	want := (800*1.25 + 200*0.125 + 50*10.0) / 1_000_000
	if math.Abs(u.CostUSD-want) > 1e-12 {
		t.Errorf("cost = %v, want %v", u.CostUSD, want)
	}

	req := f.requests[0]
	if f.auth[0] != "Bearer sk-test" {
		t.Errorf("unexpected auth header %q", f.auth[0])
	}
	if !req.Stream || req.StreamOptions == nil || !req.StreamOptions.IncludeUsage {
		t.Error("expected streaming with include_usage")
	}
	roles := []string{}
	for _, m := range req.Messages {
		roles = append(roles, m.Role)
	}
	if strings.Join(roles, ",") != "system,user,assistant,user" {
		t.Errorf("unexpected roles %v", roles)
	}
	if len(req.Tools) != 0 {
		t.Errorf("expected no tools when none are allowed, got %d", len(req.Tools))
	}
}

func TestOpenAIToolLoop_UnknownModelHasNoCost(t *testing.T) {
	f := &fakeOpenAI{replies: [][]string{{textChunk("ok"), usageChunk(10, 0, 5)}}}
	events, err := runFakeLoop(t, f, Request{Message: "hi", Model: "gpt-5.5"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	u := events[len(events)-1].Usage
	if u.CostUSD != 0 || u.InputTokens != 10 || u.OutputTokens != 5 {
		t.Errorf("unexpected usage for unpriced model: %+v", u)
	}
}

func TestOpenAIToolLoop_ToolCallRoundTrip(t *testing.T) {
	toolCallChunks := []string{
		`{"choices":[{"delta":{"content":"Checking","tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_pod_logs","arguments":""}}]}}]}`,
		`{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\"pod\":"}}]}}]}`,
		`{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"web\"}"}}]}}]}`,
		usageChunk(100, 0, 10),
	}
	f := &fakeOpenAI{replies: [][]string{toolCallChunks, {textChunk("The pod is fine."), usageChunk(150, 100, 20)}}}
	req := Request{
		Message:         "why is web failing?",
		Model:           "gpt-5",
		AllowedTools:    []string{GetConfig().MCPPrefix + "get_pod_logs"},
		AllowedCommands: []string{"kubectl get"},
	}
	events, err := runFakeLoop(t, f, req, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	var types []string
	for _, e := range events {
		types = append(types, e.Type)
	}
	if got := strings.Join(types, ","); got != "text,tool_use,tool_result,text,done" {
		t.Fatalf("unexpected event sequence %s", got)
	}
	if events[1].ToolID != "call_1" || events[1].ToolName != "get_pod_logs" || events[1].Content != `{"pod":"web"}` {
		t.Errorf("unexpected tool_use event %+v", events[1])
	}
	// k8sClient is nil, so the tool reports an error but the loop continues.
	if !events[2].IsError || events[2].ToolID != "call_1" {
		t.Errorf("unexpected tool_result event %+v", events[2])
	}
	if u := events[4].Usage; u.InputTokens != 150 || u.CacheReadTokens != 100 || u.OutputTokens != 30 {
		t.Errorf("usage not summed across iterations: %+v", u)
	}

	// Only the allowed tool is sent to the model.
	if len(f.requests[0].Tools) != 1 || f.requests[0].Tools[0].Function.Name != "get_pod_logs" {
		t.Errorf("unexpected tools sent: %+v", f.requests[0].Tools)
	}
	// Second request carries the assistant tool call and the tool result.
	msgs := f.requests[1].Messages
	if len(msgs) != 3 {
		t.Fatalf("expected 3 messages in follow-up request, got %d", len(msgs))
	}
	asst, tool := msgs[1], msgs[2]
	if asst.Role != "assistant" || len(asst.ToolCalls) != 1 || asst.ToolCalls[0].Function.Arguments != `{"pod":"web"}` || *asst.Content != "Checking" {
		t.Errorf("unexpected assistant message %+v", asst)
	}
	if tool.Role != "tool" || tool.ToolCallID != "call_1" || !strings.HasPrefix(*tool.Content, "Error: ") {
		t.Errorf("unexpected tool message %+v", tool)
	}
}

func TestOpenAIToolLoop_HTTPError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		fmt.Fprint(w, `{"error":{"message":"Incorrect API key provided"}}`)
	}))
	defer srv.Close()
	err := runOpenAIToolLoop(context.Background(), newOpenAIClient(srv.URL, "bad"), nil, Request{Message: "hi", Model: "gpt-5"}, "gpt-5", "openAI API", lookupOpenAIPricing, func(StreamEvent) {})
	if err == nil || !strings.Contains(err.Error(), "Incorrect API key provided") || !strings.Contains(err.Error(), "401") {
		t.Errorf("unexpected error: %v", err)
	}
}

func TestOpenAIToolLoop_StreamErrorChunk(t *testing.T) {
	f := &fakeOpenAI{replies: [][]string{{`{"error":{"message":"server overloaded"}}`}}}
	_, err := runFakeLoop(t, f, Request{Message: "hi", Model: "gpt-5"}, nil)
	if err == nil || !strings.Contains(err.Error(), "server overloaded") {
		t.Errorf("unexpected error: %v", err)
	}
}

func TestOpenAIToolLoop_CancelStopsRequest(t *testing.T) {
	started := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: %s\n\n", textChunk("partial"))
		w.(http.Flusher).Flush()
		close(started)
		<-r.Context().Done() // hold the stream open until the client goes away
	}))
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		errCh <- runOpenAIToolLoop(ctx, newOpenAIClient(srv.URL, "k"), nil, Request{Message: "hi", Model: "gpt-5"}, "gpt-5", "openAI API", lookupOpenAIPricing, func(StreamEvent) {})
	}()
	<-started
	cancel()
	select {
	case err := <-errCh:
		if !errors.Is(err, context.Canceled) {
			t.Errorf("expected context.Canceled, got %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("cancel did not stop the request")
	}
}

func TestBuildOpenAITools_FiltersAllowed(t *testing.T) {
	if got := buildOpenAITools(nil); len(got) != 0 {
		t.Errorf("expected no tools for empty allowlist, got %d", len(got))
	}
	got := buildOpenAITools([]string{GetConfig().MCPPrefix + "get_pod_logs", "list_resources"})
	names := map[string]bool{}
	for _, tool := range got {
		names[tool.Function.Name] = true
		if tool.Type != "function" {
			t.Errorf("unexpected tool type %q", tool.Type)
		}
		schema, ok := tool.Function.Parameters.(map[string]interface{})
		if !ok || schema["properties"] == nil {
			t.Errorf("tool %s: parameters must be an object schema with properties", tool.Function.Name)
		}
	}
	if len(names) != 2 || !names["get_pod_logs"] || !names["list_resources"] {
		t.Errorf("unexpected tools %v", names)
	}
}

func TestLookupOpenAIPricing(t *testing.T) {
	if _, ok := lookupOpenAIPricing("gpt-5"); !ok {
		t.Error("expected gpt-5 to be priced")
	}
	if p, ok := lookupOpenAIPricing("gpt-5-mini-2025-08-07"); !ok || p.InputPerMillion != 0.25 {
		t.Error("expected dated snapshot to be priced like its base model")
	}
	if _, ok := lookupOpenAIPricing("gpt-5.5"); ok {
		t.Error("gpt-5.5 must not match the gpt-5 price")
	}
}

func TestOpenAIAPIProvider_IsAvailable(t *testing.T) {
	isolateKeyStorage(t, nil)
	p := NewOpenAIAPIProvider(nil)
	available, status := p.IsAvailable()
	if available || !strings.Contains(status, "OPENAI_API_KEY") || !strings.Contains(status, "Settings → AI") {
		t.Errorf("without key: available=%v status=%q", available, status)
	}

	t.Setenv("OPENAI_API_KEY", "sk-test")
	if available, status := p.IsAvailable(); !available {
		t.Errorf("expected available with env key (status: %s)", status)
	}
}

func TestOpenAIAPIProvider_SendMessageWithoutKey(t *testing.T) {
	isolateKeyStorage(t, nil)
	err := NewOpenAIAPIProvider(nil).SendMessage(context.Background(), Request{Message: "hi"}, func(StreamEvent) {})
	if err == nil || !strings.Contains(err.Error(), "not configured") {
		t.Errorf("unexpected error: %v", err)
	}
}

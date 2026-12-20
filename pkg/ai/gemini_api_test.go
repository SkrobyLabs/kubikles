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

// fakeGemini serves scripted SSE responses, one per request, and records requests.
type fakeGemini struct {
	mu       sync.Mutex
	requests []geminiRequest
	paths    []string
	keys     []string
	replies  [][]string // SSE data payloads per request
}

func (f *fakeGemini) handler(t *testing.T) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req geminiRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Errorf("decode request: %v", err)
		}
		f.mu.Lock()
		n := len(f.requests)
		f.requests = append(f.requests, req)
		f.paths = append(f.paths, r.URL.Path+"?"+r.URL.RawQuery)
		f.keys = append(f.keys, r.Header.Get("x-goog-api-key"))
		f.mu.Unlock()
		if n >= len(f.replies) {
			t.Errorf("unexpected request #%d", n+1)
			http.Error(w, "no more replies", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, data := range f.replies[n] {
			fmt.Fprintf(w, "data: %s\r\n\r\n", data)
		}
	}
}

func geminiText(s string) string {
	b, _ := json.Marshal(map[string]any{"candidates": []any{map[string]any{
		"content": map[string]any{"role": "model", "parts": []any{map[string]any{"text": s}}},
	}}})
	return string(b)
}

func geminiFinal(prompt, cached, candidates, thoughts int) string {
	return fmt.Sprintf(`{"candidates":[{"content":{"role":"model","parts":[{"text":""}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":%d,"cachedContentTokenCount":%d,"candidatesTokenCount":%d,"thoughtsTokenCount":%d}}`,
		prompt, cached, candidates, thoughts)
}

func runFakeGeminiLoop(t *testing.T, f *fakeGemini, req Request) ([]StreamEvent, error) {
	t.Helper()
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	var events []StreamEvent
	client := newGeminiClient(srv.URL+"/v1beta/", geminiAPIKeyAuth("g-test"))
	err := runGeminiToolLoop(context.Background(), client, nil, req, req.Model, "gemini API", func(e StreamEvent) {
		events = append(events, e)
	})
	return events, err
}

func eventTypes(events []StreamEvent) string {
	var types []string
	for _, e := range events {
		types = append(types, e.Type)
	}
	return strings.Join(types, ",")
}

func TestGeminiToolLoop_StreamsTextAndReportsUsage(t *testing.T) {
	f := &fakeGemini{replies: [][]string{{geminiText("Hel"), geminiText("lo"), geminiFinal(1000, 200, 40, 10)}}}
	events, err := runFakeGeminiLoop(t, f, Request{Message: "hi", SystemPrompt: "sys", Model: "gemini-2.5-pro",
		History: []Message{{Role: "user", Content: "q"}, {Role: "assistant", Content: "a"}}})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if eventTypes(events) != "text,text,done" || events[0].Content != "Hel" || events[1].Content != "lo" {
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

	if f.keys[0] != "g-test" {
		t.Errorf("unexpected API key header %q", f.keys[0])
	}
	if f.paths[0] != "/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse" {
		t.Errorf("unexpected request path %q", f.paths[0])
	}
	req := f.requests[0]
	if req.SystemInstruction == nil || req.SystemInstruction.Parts[0].Text != "sys" {
		t.Errorf("unexpected system instruction %+v", req.SystemInstruction)
	}
	var roles []string
	for _, c := range req.Contents {
		roles = append(roles, c.Role)
	}
	if strings.Join(roles, ",") != "user,model,user" {
		t.Errorf("unexpected roles %v", roles)
	}
	if len(req.Tools) != 0 {
		t.Errorf("expected no tools when none are allowed, got %+v", req.Tools)
	}
}

func TestGeminiToolLoop_UnknownModelHasNoCost(t *testing.T) {
	f := &fakeGemini{replies: [][]string{{geminiText("ok"), geminiFinal(10, 0, 5, 0)}}}
	events, err := runFakeGeminiLoop(t, f, Request{Message: "hi", Model: "gemini-pro-latest"})
	if err != nil {
		t.Fatal(err)
	}
	u := events[len(events)-1].Usage
	if u.CostUSD != 0 || u.InputTokens != 10 || u.OutputTokens != 5 {
		t.Errorf("unexpected usage for unpriced model: %+v", u)
	}
}

func TestGeminiToolLoop_ToolCallRoundTrip(t *testing.T) {
	callChunk := `{"candidates":[{"content":{"role":"model","parts":[` +
		`{"text":"Checking"},` +
		`{"functionCall":{"name":"get_pod_logs","args":{"pod":"web"}},"thoughtSignature":"c2lnLTE="},` +
		`{"functionCall":{"id":"fc-2","name":"delete_everything","args":{}}}` +
		`]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":100,"candidatesTokenCount":10}}`
	f := &fakeGemini{replies: [][]string{{callChunk}, {geminiText("The pod is fine."), geminiFinal(150, 100, 20, 0)}}}
	req := Request{
		Message:         "why is web failing?",
		Model:           "gemini-2.5-flash",
		AllowedTools:    []string{GetConfig().MCPPrefix + "get_pod_logs"},
		AllowedCommands: []string{"kubectl get"},
	}
	events, err := runFakeGeminiLoop(t, f, req)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if got := eventTypes(events); got != "text,tool_use,tool_use,tool_result,tool_result,text,done" {
		t.Fatalf("unexpected event sequence %s", got)
	}
	if events[1].ToolID != "gemini_call_1" || events[1].ToolName != "get_pod_logs" || events[1].Content != `{"pod":"web"}` {
		t.Errorf("unexpected tool_use event %+v", events[1])
	}
	if events[2].ToolID != "fc-2" {
		t.Errorf("expected model-supplied call ID, got %+v", events[2])
	}
	// k8sClient is nil, so the allowed tool reports an error but the loop continues.
	if !events[3].IsError || events[3].ToolID != "gemini_call_1" {
		t.Errorf("unexpected tool_result event %+v", events[3])
	}
	// The tool outside the allowlist is rejected without running.
	if !events[4].IsError || !strings.Contains(events[4].Content, "not allowed") {
		t.Errorf("expected rejected tool, got %+v", events[4])
	}
	if u := events[6].Usage; u.InputTokens != 150 || u.CacheReadTokens != 100 || u.OutputTokens != 30 {
		t.Errorf("usage not summed across iterations: %+v", u)
	}

	// Only the allowed tool is declared to the model.
	tools := f.requests[0].Tools
	if len(tools) != 1 || len(tools[0].FunctionDeclarations) != 1 || tools[0].FunctionDeclarations[0].Name != "get_pod_logs" {
		t.Errorf("unexpected tools sent: %+v", tools)
	}

	// Second request replays the model turn (with its thought signature) and the results.
	contents := f.requests[1].Contents
	if len(contents) != 3 {
		t.Fatalf("expected 3 contents in follow-up request, got %d", len(contents))
	}
	model, results := contents[1], contents[2]
	if model.Role != "model" || len(model.Parts) != 3 || model.Parts[0].Text != "Checking" ||
		model.Parts[1].FunctionCall == nil || model.Parts[1].ThoughtSignature != "c2lnLTE=" {
		t.Errorf("unexpected model content %+v", model)
	}
	if results.Role != "user" || len(results.Parts) != 2 {
		t.Fatalf("unexpected function response content %+v", results)
	}
	r0, r1 := results.Parts[0].FunctionResponse, results.Parts[1].FunctionResponse
	if r0 == nil || r0.Name != "get_pod_logs" || r0.ID != "" || r0.Response["error"] == nil {
		t.Errorf("unexpected first function response %+v", r0)
	}
	if r1 == nil || r1.ID != "fc-2" || r1.Response["error"] == nil {
		t.Errorf("unexpected second function response %+v", r1)
	}
}

func TestGeminiToolLoop_HTTPError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		fmt.Fprint(w, `[{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}]`)
	}))
	defer srv.Close()
	err := runGeminiToolLoop(context.Background(), newGeminiClient(srv.URL, geminiAPIKeyAuth("bad")), nil,
		Request{Message: "hi"}, "gemini-2.5-pro", "gemini API", func(StreamEvent) {})
	if err == nil || !strings.Contains(err.Error(), "API key not valid") || !strings.Contains(err.Error(), "400") {
		t.Errorf("unexpected error: %v", err)
	}
}

func TestGeminiToolLoop_BlockedResponse(t *testing.T) {
	f := &fakeGemini{replies: [][]string{{`{"candidates":[{"finishReason":"SAFETY"}]}`}}}
	_, err := runFakeGeminiLoop(t, f, Request{Message: "hi", Model: "gemini-2.5-pro"})
	if err == nil || !strings.Contains(err.Error(), "SAFETY") {
		t.Errorf("unexpected error: %v", err)
	}
	f = &fakeGemini{replies: [][]string{{`{"promptFeedback":{"blockReason":"OTHER"}}`}}}
	_, err = runFakeGeminiLoop(t, f, Request{Message: "hi", Model: "gemini-2.5-pro"})
	if err == nil || !strings.Contains(err.Error(), "OTHER") {
		t.Errorf("unexpected error: %v", err)
	}
}

func TestGeminiToolLoop_SkipsThoughtText(t *testing.T) {
	thought := `{"candidates":[{"content":{"role":"model","parts":[{"text":"thinking...","thought":true}]}}]}`
	f := &fakeGemini{replies: [][]string{{thought, geminiText("answer"), geminiFinal(1, 0, 1, 0)}}}
	events, err := runFakeGeminiLoop(t, f, Request{Message: "hi", Model: "gemini-2.5-pro"})
	if err != nil {
		t.Fatal(err)
	}
	if eventTypes(events) != "text,done" || events[0].Content != "answer" {
		t.Errorf("unexpected events %+v", events)
	}
}

func TestGeminiToolLoop_CancelStopsRequest(t *testing.T) {
	started := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: %s\n\n", geminiText("partial"))
		w.(http.Flusher).Flush()
		close(started)
		<-r.Context().Done() // hold the stream open until the client goes away
	}))
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		errCh <- runGeminiToolLoop(ctx, newGeminiClient(srv.URL, geminiAPIKeyAuth("k")), nil,
			Request{Message: "hi"}, "gemini-2.5-pro", "gemini API", func(StreamEvent) {})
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

func TestBuildGeminiFunctionDecls_FiltersAllowed(t *testing.T) {
	if got := buildGeminiFunctionDecls(nil); len(got) != 0 {
		t.Errorf("expected no declarations for empty allowlist, got %d", len(got))
	}
	got := buildGeminiFunctionDecls([]string{GetConfig().MCPPrefix + "get_pod_logs", "list_resources"})
	names := map[string]bool{}
	for _, d := range got {
		names[d.Name] = true
		if d.Parameters != nil {
			schema, ok := d.Parameters.(map[string]interface{})
			if !ok || len(schema["properties"].(map[string]interface{})) == 0 {
				t.Errorf("tool %s: parameters must be an object schema with properties", d.Name)
			}
		}
	}
	if len(names) != 2 || !names["get_pod_logs"] || !names["list_resources"] {
		t.Errorf("unexpected declarations %v", names)
	}
}

func TestLookupGeminiPricing(t *testing.T) {
	if _, ok := lookupGeminiPricing("gemini-2.5-pro"); !ok {
		t.Error("expected gemini-2.5-pro to be priced")
	}
	if _, ok := lookupGeminiPricing("models/gemini-2.5-flash"); !ok {
		t.Error("expected models/ prefix to be ignored")
	}
	if _, ok := lookupGeminiPricing("gemini-2.5-flash-image"); ok {
		t.Error("gemini-2.5-flash-image must not match the gemini-2.5-flash price")
	}
}

func TestGeminiAPIProvider_IsAvailable(t *testing.T) {
	isolateKeyStorage(t, nil)
	p := NewGeminiAPIProvider(nil)
	available, status := p.IsAvailable()
	if available || !strings.Contains(status, "GEMINI_API_KEY") || !strings.Contains(status, "Settings → AI") {
		t.Errorf("without key: available=%v status=%q", available, status)
	}

	t.Setenv("GEMINI_API_KEY", "g-test")
	if available, status := p.IsAvailable(); !available {
		t.Errorf("expected available with env key (status: %s)", status)
	}
}

func TestGeminiAPIProvider_SendMessageWithoutKey(t *testing.T) {
	isolateKeyStorage(t, nil)
	err := NewGeminiAPIProvider(nil).SendMessage(context.Background(), Request{Message: "hi"}, func(StreamEvent) {})
	if err == nil || !strings.Contains(err.Error(), "not configured") {
		t.Errorf("unexpected error: %v", err)
	}
}

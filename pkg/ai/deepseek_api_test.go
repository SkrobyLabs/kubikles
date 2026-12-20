package ai

import (
	"context"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
)

// deepSeekUsageChunk is a final usage chunk in DeepSeek's format, which counts
// cached prompt tokens in prompt_cache_hit_tokens.
func deepSeekUsageChunk(prompt, cacheHit, completion int) string {
	return fmt.Sprintf(`{"choices":[],"usage":{"prompt_tokens":%d,"completion_tokens":%d,"prompt_cache_hit_tokens":%d,"prompt_cache_miss_tokens":%d}}`, prompt, completion, cacheHit, prompt-cacheHit)
}

// runFakeDeepSeek sends req through a DeepSeekAPIProvider pointed at f.
func runFakeDeepSeek(t *testing.T, f *fakeOpenAI, req Request) ([]StreamEvent, error) {
	t.Helper()
	isolateKeyStorage(t, nil)
	t.Setenv("DEEPSEEK_API_KEY", "sk-deepseek")
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	p := NewDeepSeekAPIProvider(nil)
	p.baseURL = srv.URL
	var events []StreamEvent
	err := p.SendMessage(context.Background(), req, func(e StreamEvent) {
		events = append(events, e)
	})
	return events, err
}

func eventTypes(events []StreamEvent) string {
	types := make([]string, len(events))
	for i, e := range events {
		types[i] = e.Type
	}
	return strings.Join(types, ",")
}

func TestDeepSeekAPIProvider_ChatToolCallRoundTrip(t *testing.T) {
	toolCall := `{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_0","type":"function","function":{"name":"get_pod_logs","arguments":"{\"pod\":\"web\"}"}}]}}]}`
	f := &fakeOpenAI{replies: [][]string{
		{toolCall, deepSeekUsageChunk(100, 0, 10)},
		{textChunk("The logs show a crash."), deepSeekUsageChunk(150, 64, 20)},
	}}
	req := Request{
		Message:      "why is web failing?",
		Model:        "deepseek-chat",
		AllowedTools: []string{GetConfig().MCPPrefix + "get_pod_logs"},
	}
	events, err := runFakeDeepSeek(t, f, req)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if got := eventTypes(events); got != "tool_use,tool_result,text,done" {
		t.Fatalf("unexpected event sequence %s", got)
	}
	if f.auth[0] != "Bearer sk-deepseek" {
		t.Errorf("unexpected Authorization header %q", f.auth[0])
	}
	if f.requests[0].Model != "deepseek-chat" {
		t.Errorf("unexpected model %q", f.requests[0].Model)
	}
	if len(f.requests[0].Tools) != 1 || f.requests[0].Tools[0].Function.Name != "get_pod_logs" {
		t.Errorf("unexpected tools sent: %+v", f.requests[0].Tools)
	}
	// The follow-up request carries the tool result.
	msgs := f.requests[1].Messages
	if last := msgs[len(msgs)-1]; last.Role != "tool" || last.ToolCallID != "call_0" {
		t.Errorf("tool result not sent back: %+v", last)
	}
	u := events[len(events)-1].Usage
	if u.InputTokens != 186 || u.CacheReadTokens != 64 || u.OutputTokens != 30 || u.CostUSD != 0 {
		t.Errorf("unexpected usage %+v", u)
	}
}

func TestDeepSeekAPIProvider_ReasonerSendsNoTools(t *testing.T) {
	reasoning := `{"choices":[{"delta":{"content":null,"reasoning_content":"Thinking..."}}]}`
	f := &fakeOpenAI{replies: [][]string{{reasoning, textChunk("Pods restart when probes fail."), deepSeekUsageChunk(50, 0, 30)}}}
	req := Request{
		Message:      "why do pods restart?",
		Model:        "deepseek-reasoner",
		AllowedTools: []string{GetConfig().MCPPrefix + "get_pod_logs"},
	}
	events, err := runFakeDeepSeek(t, f, req)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if got := eventTypes(events); got != "text,done" {
		t.Fatalf("unexpected event sequence %s", got)
	}
	if events[0].Content != "Pods restart when probes fail." {
		t.Errorf("reasoning content leaked into the answer: %q", events[0].Content)
	}
	if len(f.requests) != 1 || len(f.requests[0].Tools) != 0 {
		t.Errorf("expected one request without tools, got %+v", f.requests)
	}
}

func TestDeepSeekAPIProvider_ReasonerRejectsUnofferedToolCall(t *testing.T) {
	toolCall := `{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_0","type":"function","function":{"name":"get_pod_logs","arguments":"{}"}}]}}]}`
	f := &fakeOpenAI{replies: [][]string{{toolCall}, {textChunk("ok")}}}
	req := Request{
		Message:      "hi",
		Model:        "deepseek-reasoner",
		AllowedTools: []string{GetConfig().MCPPrefix + "get_pod_logs"},
	}
	events, err := runFakeDeepSeek(t, f, req)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !events[1].IsError || events[1].Type != "tool_result" {
		t.Errorf("tool call outside the sent tools was not rejected: %+v", events[1])
	}
}

func TestDeepSeekSupportsTools(t *testing.T) {
	for model, want := range map[string]bool{
		"deepseek-chat":     true,
		"deepseek-reasoner": false,
		"DeepSeek-Reasoner": false,
		"deepseek-v4":       true,
	} {
		if got := deepSeekSupportsTools(model); got != want {
			t.Errorf("deepSeekSupportsTools(%q) = %v, want %v", model, got, want)
		}
	}
}

func TestDeepSeekAPIProvider_IsAvailable(t *testing.T) {
	isolateKeyStorage(t, nil)
	p := NewDeepSeekAPIProvider(nil)
	available, status := p.IsAvailable()
	if available || !strings.Contains(status, "DEEPSEEK_API_KEY") || !strings.Contains(status, "Settings → AI") {
		t.Errorf("without key: available=%v status=%q", available, status)
	}

	t.Setenv("DEEPSEEK_API_KEY", "sk-test")
	if available, status := p.IsAvailable(); !available {
		t.Errorf("expected available with env key (status: %s)", status)
	}
}

func TestDeepSeekAPIProvider_SendMessageWithoutKey(t *testing.T) {
	isolateKeyStorage(t, nil)
	err := NewDeepSeekAPIProvider(nil).SendMessage(context.Background(), Request{Message: "hi"}, func(StreamEvent) {})
	if err == nil || !strings.Contains(err.Error(), "not configured") {
		t.Errorf("unexpected error: %v", err)
	}
}

package ai

import (
	"encoding/json"
	"testing"
)

func TestAllowedToolDefs_OnlyAllowed(t *testing.T) {
	if defs := allowedToolDefs(nil); len(defs) != 0 {
		t.Errorf("expected no tools for empty allowlist, got %d", len(defs))
	}
	defs := allowedToolDefs([]string{GetConfig().MCPPrefix + "get_pod_logs", "not_a_tool"})
	if len(defs) != 1 || defs[0].Name != "get_pod_logs" {
		t.Errorf("unexpected tool defs %+v", defs)
	}
}

func TestExecuteToolCalls_NilClientAndBadInput(t *testing.T) {
	calls := []toolCall{
		{ID: "a", Name: "get_pod_logs", Input: json.RawMessage(`{"pod":"x"}`)},
		{ID: "b", Name: "list_resources", Input: json.RawMessage(`{}`)},
	}
	var events []StreamEvent
	results := executeToolCalls(nil, calls, []string{"get_pod_logs", "list_resources"}, func(e StreamEvent) { events = append(events, e) })
	if len(results) != 2 || len(events) != 2 {
		t.Fatalf("expected 2 results and events, got %d/%d", len(results), len(events))
	}
	for i, r := range results {
		if r.Call.ID != calls[i].ID || !r.IsError {
			t.Errorf("result %d: %+v", i, r)
		}
		if events[i].Type != "tool_result" || events[i].ToolID != calls[i].ID || !events[i].IsError {
			t.Errorf("event %d: %+v", i, events[i])
		}
	}
}

func TestExecuteToolCalls_RejectsToolOutsideAllowlist(t *testing.T) {
	calls := []toolCall{{ID: "a", Name: "run_command", Input: json.RawMessage(`{"command":"kubectl get pods"}`)}}
	results := executeToolCalls(nil, calls, []string{GetConfig().MCPPrefix + "get_pod_logs"}, nil)
	if len(results) != 1 || !results[0].IsError || results[0].Content != `tool "run_command" is not allowed` {
		t.Errorf("expected rejection, got %+v", results)
	}
}

func TestEmitToolUses(t *testing.T) {
	var events []StreamEvent
	emitToolUses([]toolCall{{ID: "a", Name: "get_events", Input: json.RawMessage(`{ "ns" : "x" }`)}}, func(e StreamEvent) {
		events = append(events, e)
	})
	if len(events) != 1 || events[0].Type != "tool_use" || events[0].ToolName != "get_events" || events[0].Content != `{"ns":"x"}` {
		t.Errorf("unexpected events %+v", events)
	}
}

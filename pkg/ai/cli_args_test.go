package ai

import (
	"strings"
	"testing"
)

func TestCLIOptionIsolation(t *testing.T) {
	for _, tc := range []struct {
		id, option, want string
		build            func(Request) []string
	}{
		{"codex-cli", "high", `model_reasoning_effort="high"`, func(r Request) []string { return buildCodexCLIArgs(r, "kubikles") }},
		{"claude-cli", "medium", "--effort medium", func(r Request) []string { return buildClaudeCLIArgs(r, "config", "prompt") }},
		{"gemini-cli", "plan", "--approval-mode=plan", geminiArgs},
	} {
		t.Run(tc.id, func(t *testing.T) {
			if len(ManagedCLIArgs(tc.id)) == 0 {
				t.Fatal("missing managed flags")
			}
			got := strings.Join(tc.build(Request{CLIOption: tc.option}), " ")
			if !strings.Contains(got, tc.want) {
				t.Errorf("option missing in %s", got)
			}
			for _, option := range []string{"default", "--dangerously-skip-permissions", "-c mcp_servers.x.command=other"} {
				if strings.Join(tc.build(Request{CLIOption: option}), " ") != strings.Join(tc.build(Request{}), " ") {
					t.Errorf("unexpected override %q", option)
				}
			}
		})
	}
}

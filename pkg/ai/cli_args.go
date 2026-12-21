package ai

import "strings"

// ManagedCLIArgs renders the same arguments used for a turn, with placeholders
// for request data. Only provider options can change from Settings.
func ManagedCLIArgs(id string) []string {
	req := Request{Model: "<model>", K8sContext: "<context>", AllowedTools: []string{GetConfig().MCPPrefix + "<tools>"}, AllowedCommands: []string{"<commands>"}}
	switch id {
	case "codex-cli":
		args := buildCodexCLIArgs(req, "<kubikles>")
		unescape := strings.NewReplacer(`\u003c`, "<", `\u003e`, ">")
		for i, arg := range args {
			args[i] = unescape.Replace(arg)
		}
		return args
	case "claude-cli":
		return buildClaudeCLIArgs(req, "<mcp-config>", "<system-prompt>")
	case "gemini-cli":
		return geminiArgs(req)
	}
	return nil
}

// mcpShortNames returns the Kubikles MCP tool names (without prefix) in allowedTools.
func mcpShortNames(allowedTools []string) []string {
	prefix := GetConfig().MCPPrefix
	var names []string
	for _, t := range allowedTools {
		if strings.HasPrefix(t, prefix) {
			if name := strings.TrimPrefix(t, prefix); name != "" {
				names = append(names, name)
			}
		}
	}
	return names
}

// kubiklesMCPArgs builds the arguments for `kubikles --mcp-server`.
func kubiklesMCPArgs(k8sContext string, shortNames, allowedCommands []string, extraPaths ...string) []string {
	args := []string{"--mcp-server"}
	if k8sContext != "" {
		args = append(args, "--k8s-context", k8sContext)
	}
	for _, path := range extraPaths {
		args = append(args, "--extra-kubeconfig", path)
	}
	if len(shortNames) > 0 {
		args = append(args, "--allowed-tools", strings.Join(shortNames, ","))
	}
	// Always pass the command allowlist so the server does not fall back to defaults.
	return append(args, "--allowed-commands", strings.Join(allowedCommands, "|"))
}

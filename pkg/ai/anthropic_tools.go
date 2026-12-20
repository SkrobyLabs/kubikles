package ai

import (
	"kubikles/pkg/k8s"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/packages/param"
)

// Anthropic-specific conversions for the shared tool loop helpers in tool_exec.go.

// buildToolParams converts the allowed ToolDefs into Anthropic API ToolUnionParam format.
func buildToolParams(allowedTools []string) []anthropic.ToolUnionParam {
	var params []anthropic.ToolUnionParam
	for _, td := range allowedToolDefs(allowedTools) {
		schema := td.InputSchema.(map[string]interface{})
		tp := anthropic.ToolUnionParam{
			OfTool: &anthropic.ToolParam{
				Name:        td.Name,
				Description: param.NewOpt(td.Description),
				InputSchema: buildInputSchema(schema),
			},
		}
		params = append(params, tp)
	}
	// Cache the tool definitions as part of the stable prefix (tools precede the
	// system prompt in the prefix hash). Marking only the last tool caches all of
	// them as one block.
	if len(params) > 0 {
		params[len(params)-1].OfTool.CacheControl = anthropic.NewCacheControlEphemeralParam()
	}
	return params
}

// buildInputSchema converts a map-based JSON schema into ToolInputSchemaParam.
func buildInputSchema(schema map[string]interface{}) anthropic.ToolInputSchemaParam {
	result := anthropic.ToolInputSchemaParam{
		Type: "object",
	}
	if props, ok := schema["properties"]; ok {
		result.Properties = props
	}
	if req, ok := schema["required"].([]string); ok {
		result.Required = req
	}
	return result
}

// extractToolUses returns the tool_use content blocks from a completed message.
func extractToolUses(msg *anthropic.Message) []anthropic.ToolUseBlock {
	var uses []anthropic.ToolUseBlock
	for _, block := range msg.Content {
		if tu, ok := block.AsAny().(anthropic.ToolUseBlock); ok {
			uses = append(uses, tu)
		}
	}
	return uses
}

// anthropicToolCalls converts tool_use blocks to vendor-neutral tool calls.
func anthropicToolCalls(toolUses []anthropic.ToolUseBlock) []toolCall {
	calls := make([]toolCall, len(toolUses))
	for i, tu := range toolUses {
		calls[i] = toolCall{ID: tu.ID, Name: tu.Name, Input: tu.Input}
	}
	return calls
}

// executeToolsAndBuildResult executes each tool call and returns a user message containing tool results.
// onEvent (may be nil) receives a tool_result StreamEvent per tool right after execution.
func executeToolsAndBuildResult(k8sClient *k8s.Client, toolUses []anthropic.ToolUseBlock, allowedTools []string, onEvent func(StreamEvent)) anthropic.MessageParam {
	results := executeToolCalls(k8sClient, anthropicToolCalls(toolUses), allowedTools, onEvent)
	blocks := make([]anthropic.ContentBlockParamUnion, len(results))
	for i, r := range results {
		blocks[i] = anthropic.NewToolResultBlock(r.Call.ID, r.Content, r.IsError)
	}
	return anthropic.NewUserMessage(blocks...)
}

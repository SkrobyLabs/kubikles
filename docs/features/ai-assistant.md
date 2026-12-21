<!-- solution-docs:begin feature-ai-assistant -->
# AI Assistant

## What it does

Chat with an AI assistant that can actually look at your cluster. Instead of a
generic chatbot, the assistant is wired to a registry of cluster tools — read pod
logs, fetch YAML, list resources, inspect events, trace dependencies, check RBAC,
pull metrics — so it can investigate a question rather than guess at it. Responses
stream token by token, tool calls are shown inline as they happen, and token usage
and cost are surfaced per turn. The same tool surface is exposed over an MCP server,
so the assistant can also be driven headlessly.

Providers are pluggable: the assistant talks to an AI backend through a provider
interface, with an Anthropic API provider, a Claude on Vertex AI provider, a
Claude on Amazon Bedrock provider, an OpenAI API provider, a Gemini API
provider, a Gemini on Vertex AI provider, a DeepSeek API provider, a Claude Code CLI
provider, a Codex CLI provider and a Gemini CLI provider registered out of the
box, and a model picker that groups the available models by provider. The OpenAI
API provider (`openai-api`) uses an OpenAI API key and runs the same in-process
tool loop as the Anthropic API provider, so the Codex CLI is not needed; it
reports token usage per turn, and a cost only for models with a known price. The
Gemini API provider (`gemini-api`) uses a Gemini API key (`GEMINI_API_KEY` or
Settings → AI) with the same in-process tool loop and usage reporting. The
Gemini on Vertex AI provider (`gemini-vertex`) runs the same Gemini client and
tool loop against Vertex AI, with the same project, region and Google
credentials as Claude on Vertex AI; it offers pinned Gemini 2.5 models. The
DeepSeek API provider (`deepseek-api`) uses a DeepSeek API key with the same
OpenAI-compatible client and tool loop; it offers `deepseek-chat` (with tools) and
`deepseek-reasoner`, which is sent no tools and answers from the conversation
alone, and it reports token usage without a cost. Both Vertex AI providers use your Google
Application Default Credentials (`gcloud auth application-default login`) and the
project and region set in Settings → AI; Kubikles stores no Google secrets. The
Claude Code CLI provider (`claude-cli`) runs `claude -p` with the user's existing
Claude login; it gets only the Kubikles MCP tools (Claude Code's own shell, file
and web tools are off), loads no user settings or other MCP servers, and saves no
session to `~/.claude`. The Gemini CLI provider (`gemini-cli`) uses the user's
existing `gemini` login and gives the model only the Kubikles tools; the CLI's own
shell, file and web tools stay off, and the user's `~/.gemini` files are not
changed.

All three CLI providers pass the active context and the ordered list of extra
kubeconfig paths to the Kubikles MCP server. The server loads that context
directly. The `run_command` tool sets the selected context and kubeconfig files
for kubectl and Helm without changing the terminal's defaults.

Codex CLI uses your login in a temporary working directory. It ignores your
personal config.toml, disables shell and web search, and runs in a read-only
sandbox. When tools are enabled, Codex must connect to the Kubikles MCP server.
Kubikles preapproves calls on that server for headless use and restricts tools
and commands to your allowlists. The assistant can discover deferred tools with
`tool_search`. The chat shows the tool call and its result or error.

## Why it exists

Diagnosing Kubernetes problems is exactly the kind of read-heavy, multi-step
investigation an assistant is good at — *if* it can see the cluster. Giving it a
constrained, allowlisted set of read-oriented tools lets it do real work (correlate
logs with events, follow a dependency chain) while keeping it inside guardrails.
Building on a provider abstraction avoids locking the product to one vendor.

## Notable constraints

- The assistant can only call registered tools, and its shell tool only runs
  commands matching a configured prefix allowlist — its reach is bounded by that
  allowlist plus your cluster RBAC, not by the model's discretion.
- It needs a configured, available provider (e.g. an Anthropic, OpenAI, Gemini or DeepSeek API key, a Vertex
  AI project, region and Google credentials, an AWS region plus AWS credentials
  for Bedrock, or the Claude Code, Codex or Gemini CLI (0.25.0+) installed and
  logged in); with none available the panel reports the provider as unavailable
  and names what is missing.
- The Bedrock provider uses the standard AWS credential chain (environment, shared
  config and profile, SSO), or the profile set in Settings → AI → Amazon Bedrock.
  A Bedrock API key in `AWS_BEARER_TOKEN_BEDROCK` takes precedence over both.
  Kubikles stores no AWS secrets. Model aliases map to the cross-region inference
  profile of the region's geography; a full Bedrock model ID, inference profile ID
  or ARN entered as a custom model is used as is.
- API keys are kept per vendor (Anthropic, OpenAI, Gemini, DeepSeek): an
  environment variable such as `OPENAI_API_KEY` wins, otherwise the key set in
  Settings > AI is read from the OS keyring, or from a 0600 file in the
  Kubikles config directory when no keyring is available. Keys never go into
  the settings file.
- The model picker gets each provider's models at runtime where the vendor
  offers a list: the Anthropic, OpenAI, Gemini and DeepSeek model APIs (with
  the configured API key), Bedrock inference profiles (with AWS credentials) and
  the installed Codex CLI's model catalog. OpenAI is filtered to chat models and
  Gemini to models that support `generateContent`. The Claude providers keep the
  `sonnet`, `opus` and `haiku` aliases at the top. Lists are fetched in parallel
  with a 5-second timeout and cached for an hour; saving or clearing an API key,
  or changing the Bedrock or Vertex AI settings, refreshes the affected
  provider. If a query fails or times out, or the provider is not available, the
  picker shows the built-in list. Claude and Gemini on Vertex AI, the Claude Code
  CLI and the Gemini CLI always use the built-in list: Vertex AI has no list of
  the models a project can call, and the two CLIs have no machine-readable model
  list. A model that is not listed can still be entered as a custom model.
- At start the assistant uses the first available provider in registration
  order (Anthropic API, Anthropic on Vertex AI, Anthropic on Bedrock, OpenAI
  API, Gemini API, Gemini on Vertex AI, DeepSeek API, Claude Code CLI, Codex CLI, then Gemini CLI), so the default is the same on every
  start; a model chosen in the picker switches provider per request.
- Settings → AI configures one provider at a time: pick a provider (grouped by
  vendor, with its access mode and a green or yellow status dot), fill in only
  that provider's fields (API key, Vertex AI project and region, Bedrock region
  and profile, or CLI options), choose its default model, and use "Use as
  default for new chats" to make it the chat default (`ai.model`). Other code can
  open this panel with `openConfigEditor({ section: 'ai', provider })`.
- Expand **Managed CLI flags** in Settings → AI to inspect the argument
  template. Choose reasoning effort for Codex or Claude Code, or approval mode
  for Gemini. The default leaves the choice to the model or CLI. Changes apply
  on the next message. Kubikles controls output format, authentication isolation,
  sandbox settings and MCP registration.
- Each chat has its own provider and model. A new chat starts with the default
  (`ai.model`); the picker above the chat input changes the model of the current
  chat only, and chat history restores each chat's model (chats saved before
  this feature use `ai.model`). The picker lists configured providers by vendor
  with their models, and providers that are not configured under "Not
  configured" with a "Set up" action that opens Settings → AI for that
  provider. It is disabled while a response streams. When the chat's provider
  is not available, the panel shows the status, the picker and an "Open AI
  settings" button.
- Answers are model-generated and should be verified before acting on them,
  especially for any change to the cluster.

[Code entry point](../../pkg/ai)

_Generated by solution-docs against commit `2e0b909` on 2026-12-03._
<!-- solution-docs:end feature-ai-assistant -->

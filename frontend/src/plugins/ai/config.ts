interface AIVertexConfig {
    project: string;
    region: string;
}

interface AIConfig {
    model: string;
    // Default model per provider: provider registry key -> model name (without the provider prefix)
    providerModels?: Record<string, string>;
    codexEffort?: string;
    claudeEffort?: string;
    geminiApprovalMode?: string;
    panelWidth: number;
    allowedTools: string[];
    vertex: AIVertexConfig;
    bedrock?: {
        region?: string;
        profile?: string;
    };
}

export const aiDefaults: AIConfig = {
    model: 'sonnet',
    codexEffort: 'default',
    claudeEffort: 'default',
    geminiApprovalMode: 'default',
    panelWidth: 384,
    allowedTools: [
        'get_pod_logs', 'get_resource_yaml', 'list_resources',
        'get_events', 'describe_resource', 'list_crds',
        'list_custom_resources', 'get_custom_resource_yaml'
    ],
    vertex: {
        project: '',
        region: ''
    }
};

export const aiSchema: Record<string, any> = {
    _meta: { label: 'AI', description: 'AI assistant settings' },
    model: {
        type: 'modelSelect',
        label: 'Default model for new chats',
        description: 'AI model and provider used for new chat sessions',
        default: 'anthropic-api/sonnet'
    },
    provider: {
        type: 'aiProviderPanel',
        label: 'Provider',
        description: 'Configure one AI provider at a time and set its default model',
    },
    codexEffort: {
        type: 'enum', providers: ['codex-cli'],
        label: 'Reasoning effort',
        description: 'Sets -c model_reasoning_effort. Codex uses your login and ignores personal config.toml settings.',
        options: [
            { value: 'default', label: 'Model default' },
            ...['low', 'medium', 'high', 'xhigh'].map(value => ({ value, label: value })),
        ],
        default: 'default',
    },
    claudeEffort: {
        type: 'enum', providers: ['claude-cli'],
        label: 'Reasoning effort',
        description: 'Sets the Claude Code --effort flag for each turn.',
        options: [
            { value: 'default', label: 'Model default' },
            ...['low', 'medium', 'high'].map(value => ({ value, label: value })),
        ],
        default: 'default',
    },
    geminiApprovalMode: {
        type: 'enum', providers: ['gemini-cli'],
        label: 'Approval mode',
        description: 'Sets --approval-mode. Plan mode can restrict tool calls.',
        options: [
            { value: 'default', label: 'CLI default' },
            { value: 'plan', label: 'Plan (read-only)' },
        ],
        default: 'default',
    },
    apiKey: {
        type: 'apiKey',
        vendor: 'anthropic',
        providers: ['anthropic-api'],
        label: 'Anthropic API Key',
        description: 'For Claude models. Get one at console.anthropic.com. Env: ANTHROPIC_API_KEY',
        placeholder: 'sk-ant-...',
    },
    openaiApiKey: {
        type: 'apiKey',
        vendor: 'openai',
        providers: ['openai-api'],
        label: 'OpenAI API Key',
        description: 'For OpenAI models. Get one at platform.openai.com. Env: OPENAI_API_KEY',
        placeholder: 'sk-...',
    },
    geminiApiKey: {
        type: 'apiKey',
        vendor: 'gemini',
        providers: ['gemini-api'],
        label: 'Gemini API Key',
        description: 'For Gemini models. Get one at aistudio.google.com. Env: GEMINI_API_KEY',
        placeholder: 'AIza...',
    },
    deepseekApiKey: {
        type: 'apiKey',
        vendor: 'deepseek',
        providers: ['deepseek-api'],
        label: 'DeepSeek API Key',
        description: 'For DeepSeek models. Get one at platform.deepseek.com. Env: DEEPSEEK_API_KEY',
        placeholder: 'sk-...',
    },
    vertex: {
        _meta: { label: 'Google Vertex AI', isNested: true, providers: ['anthropic-vertex', 'gemini-vertex'] },
        project: {
            type: 'string',
            label: 'Google Cloud Project',
            description: 'Project ID for Claude and Gemini models on Vertex AI. Credentials come from Google Application Default Credentials (gcloud auth application-default login).',
            placeholder: 'e.g., my-gcp-project',
            default: ''
        },
        region: {
            type: 'string',
            label: 'Region',
            description: 'Vertex AI region for Claude and Gemini models',
            placeholder: 'e.g., us-east5, europe-west1, global',
            default: ''
        }
    },
    bedrock: {
        _meta: { label: 'Amazon Bedrock', isNested: true, providers: ['anthropic-bedrock'] },
        region: {
            type: 'string',
            label: 'Region',
            description: 'AWS region for Claude on Amazon Bedrock models',
            subtext: 'Credentials come from the standard AWS credential chain (environment, shared config, SSO). Kubikles stores no AWS secrets.',
            placeholder: 'e.g., us-east-1, eu-central-1',
            default: ''
        },
        profile: {
            type: 'string',
            label: 'Profile',
            description: 'AWS shared config profile to use (optional; empty uses the default credential chain)',
            placeholder: 'e.g., bedrock',
            default: ''
        }
    },
    requestTimeout: {
        type: 'number',
        label: 'Request Timeout',
        description: 'Maximum time for an AI request before it is cancelled',
        min: 1,
        max: 60,
        step: 1,
        unit: 'min',
        default: 10
    },
    panelWidth: {
        type: 'number',
        label: 'Panel Width',
        description: 'Width of the AI assistant panel',
        min: 280,
        max: 800,
        step: 20,
        unit: 'px',
        default: 384
    },
    allowedTools: {
        type: 'checkboxGroup',
        label: 'Allowed Tools',
        description: 'Tools the AI can use. Cluster read tools are enabled by default. Dangerous tools (Bash, WebSearch) are disabled by default. Add external MCP tool names in the input below.',
        options: [
            { value: 'get_pod_logs', label: 'Get Pod Logs' },
            { value: 'get_resource_yaml', label: 'Get Resource YAML' },
            { value: 'list_resources', label: 'List Resources' },
            { value: 'get_events', label: 'Get Events' },
            { value: 'describe_resource', label: 'Describe Resource' },
            { value: 'list_crds', label: 'List CRDs' },
            { value: 'list_custom_resources', label: 'List Custom Resources' },
            { value: 'get_custom_resource_yaml', label: 'Get Custom Resource YAML' },
            { value: 'get_cluster_metrics', label: 'Get Cluster Metrics' },
            { value: 'get_pod_metrics', label: 'Get Pod Metrics' },
            { value: 'get_namespace_summary', label: 'Get Namespace Summary' },
            { value: 'get_resource_dependencies', label: 'Get Resource Dependencies' },
            { value: 'run_command', label: 'Run Command (controlled shell)', warn: true },
        ],
        default: [
            'get_pod_logs', 'get_resource_yaml', 'list_resources',
            'get_events', 'describe_resource', 'list_crds',
            'list_custom_resources', 'get_custom_resource_yaml',
            'get_cluster_metrics', 'get_pod_metrics',
            'get_namespace_summary', 'get_resource_dependencies'
        ]
    },
    commandAllowlist: {
        type: 'checkboxGroup',
        label: 'Command Allowlist',
        description: 'Command prefixes the run_command tool is allowed to execute. Only commands starting with these prefixes will run. Add custom prefixes in the input below.',
        options: [
            { value: 'kubectl get', label: 'kubectl get' },
            { value: 'kubectl describe', label: 'kubectl describe' },
            { value: 'kubectl logs', label: 'kubectl logs' },
            { value: 'kubectl top', label: 'kubectl top' },
            { value: 'kubectl explain', label: 'kubectl explain' },
            { value: 'kubectl api-resources', label: 'kubectl api-resources' },
            { value: 'kubectl api-versions', label: 'kubectl api-versions' },
            { value: 'kubectl version', label: 'kubectl version' },
            { value: 'kubectl config get-contexts', label: 'kubectl config get-contexts' },
            { value: 'kubectl config current-context', label: 'kubectl config current-context' },
            { value: 'helm list', label: 'helm list' },
            { value: 'helm status', label: 'helm status' },
            { value: 'helm get', label: 'helm get' },
            { value: 'helm history', label: 'helm history' },
            { value: 'helm search', label: 'helm search' },
            { value: 'helm show', label: 'helm show' },
        ],
        default: [
            'kubectl get', 'kubectl describe', 'kubectl logs',
            'kubectl top', 'kubectl explain', 'kubectl api-resources',
            'kubectl api-versions', 'kubectl version',
            'kubectl config get-contexts', 'kubectl config current-context',
            'helm list', 'helm status', 'helm get',
            'helm history', 'helm search', 'helm show'
        ]
    }
};

// Provider registry keys a field (or nested group) of a section belongs to, from its
// `providers` (field) or `_meta.providers` (group) entry. Returns [] for fields shared by
// all providers. fieldKey may be a nested path such as "bedrock.region".
export const getFieldProviders = (fieldKey: string): string[] => {
    const sectionSchema = aiSchema;
    const [first, ...rest] = fieldKey.split('.');
    const entry = sectionSchema[first];
    if (!entry) return [];
    if (entry._meta?.isNested) {
        const field = rest.length > 0 ? entry[rest.join('.')] : null;
        return field?.providers || entry._meta.providers || [];
    }
    return entry.providers || [];
};

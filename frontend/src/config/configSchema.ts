// Configuration schema - single source of truth for property metadata
export const configSchema: Record<string, any> = {
    app: {
        _meta: { label: 'App', description: 'Application information and diagnostics' },
        crashLogPath: {
            type: 'readonly',
            label: 'Crash Log Location',
            description: 'Log file for debugging crashes and errors',
            asyncSource: 'crashLogPath',
            showCopy: true,
            showOpenFolder: true,
            action: 'openCrashLogDir'
        },
        issueRulesDir: {
            type: 'readonly',
            label: 'Issue Rules Directory',
            description: 'Custom YAML rules for the Issue Detector are loaded from this directory',
            asyncSource: 'issueRulesDir',
            showCopy: true,
            showOpenFolder: true,
            action: 'openIssueRulesDir'
        }
    },
    logs: {
        _meta: { label: 'Logs', description: 'Log viewer settings' },
        lineWrap: {
            type: 'boolean',
            label: 'Line Wrap',
            description: 'Wrap long lines in the log viewer',
            default: true
        },
        showTimestamps: {
            type: 'boolean',
            label: 'Show Timestamps',
            description: 'Display timestamps in the log viewer',
            default: false
        },
        position: {
            type: 'enum',
            label: 'Initial Position',
            description: 'Where to start when opening logs',
            options: [
                { value: 'start', label: 'Start' },
                { value: 'end', label: 'End' },
                { value: 'all', label: 'All' }
            ],
            default: 'end'
        },
        search: {
            _meta: { label: 'Search', isNested: true },
            debounceMs: {
                type: 'number',
                label: 'Debounce',
                description: 'Delay before search triggers in search-as-you-type mode',
                min: 0,
                max: 2000,
                step: 50,
                unit: 'ms',
                default: 200
            },
            searchOnEnter: {
                type: 'boolean',
                label: 'Search on Enter',
                description: 'Only search when pressing Enter (otherwise search as you type)',
                default: true
            },
            useRegex: {
                type: 'boolean',
                label: 'Use Regex',
                description: 'Enable regex matching by default',
                default: false
            },
            filterOnly: {
                type: 'boolean',
                label: 'Filter Only',
                description: 'Show only matching lines by default',
                default: true
            },
            contextLinesBefore: {
                type: 'number',
                label: 'Context Lines Before',
                description: 'Lines to show before matches when filtering',
                min: 0,
                max: 20,
                step: 1,
                default: 1
            },
            contextLinesAfter: {
                type: 'number',
                label: 'Context Lines After',
                description: 'Lines to show after matches when filtering',
                min: 0,
                max: 20,
                step: 1,
                default: 5
            }
        }
    },
    kubernetes: {
        _meta: { label: 'Kubernetes', description: 'Kubernetes API and metrics settings' },
        apiTimeoutMs: {
            type: 'number',
            label: 'API Timeout',
            description: 'Timeout for Kubernetes API requests. Increase for slow clusters.',
            min: 10000,
            max: 300000,
            step: 5000,
            unit: 'ms',
            default: 60000
        },
        metricsPollIntervalMs: {
            type: 'number',
            label: 'Metrics Poll Interval',
            description: 'How often to refresh CPU/Memory metrics in resource list views',
            min: 5000,
            max: 300000,
            step: 1000,
            unit: 'ms',
            default: 30000
        },
        connectionTestTimeoutSeconds: {
            type: 'number',
            label: 'Connection Test Timeout',
            description: 'When switching contexts, a connectivity check runs first to fail fast if cluster is unreachable',
            subtext: 'Increase for high-latency clusters. Decrease for faster failure detection.',
            min: 1,
            max: 30,
            step: 1,
            unit: 's',
            default: 5
        },
        nodeDebugImage: {
            type: 'string',
            label: 'Node Debug Shell Image',
            description: 'Default container image for node debug shell sessions',
            placeholder: 'e.g., alpine:latest, nicolaka/netshoot:latest',
            default: 'alpine:latest'
        },
        extraKubeconfigPaths: {
            type: 'hidden',
            label: 'Additional Kubeconfig Paths',
            description: 'Extra kubeconfig files to merge contexts from',
            default: []
        }
    },
    performance: {
        _meta: { label: 'Performance', description: 'Performance panel settings' },
        pollIntervalMs: {
            type: 'number',
            label: 'Poll Interval',
            description: 'How often to refresh performance data',
            min: 500,
            max: 10000,
            step: 100,
            unit: 'ms',
            default: 1500
        },
        eventCoalescerMs: {
            type: 'number',
            label: 'Event Coalescer',
            description: 'Frame interval for resource event batching (lower = more responsive)',
            min: 1,
            max: 100,
            step: 1,
            unit: 'ms',
            default: 16
        },
        enableRequestCancellation: {
            type: 'boolean',
            label: 'Enable Request Cancellation',
            description: 'Cancel in-flight API requests when navigating away',
            subtext: 'Disable if experiencing slow navigation. Works around Go HTTP/2 bug where cancellation causes performance collapse.',
            default: true
        },
        forceHttp1: {
            type: 'boolean',
            label: 'Force HTTP/1.1',
            description: 'Use HTTP/1.1 instead of HTTP/2',
            subtext: 'Opens multiple TCP connections for parallel requests, avoiding HTTP/2 flow control bottlenecks. Requires context switch.',
            default: false
        },
        bulkTransport: {
            type: 'enum',
            label: 'Bulk Transport',
            description: 'Fetch large read results over a same-origin HTTP route instead of the bridge',
            options: [
                { value: 'auto', label: 'Auto (where supported)' },
                { value: 'off', label: 'Off (always use the bridge)' }
            ],
            default: 'auto'
        },
        viewStore: {
            type: 'boolean',
            label: 'Windowed Lists',
            description: 'Render supported lists (including custom resources) from backend row views',
            subtext: 'The backend sorts, filters and windows the list, so memory stays flat on very large clusters. Ignored when the backend disables views (KUBIKLES_VIEWS=0).',
            default: true
        },
        viewWorker: {
            type: 'enum',
            label: 'List Worker',
            description: 'Run windowed-list fetching and decoding in a Web Worker',
            subtext: 'Auto uses a worker only where the in-app probe shows it works on this machine, and steps down automatically if it stops responding. Applies to lists opened after the change.',
            options: [
                { value: 'auto', label: 'Auto (where supported)' },
                { value: 'off', label: 'Off (main thread)' }
            ],
            default: 'auto'
        },
        legacyEventDedupe: {
            type: 'boolean',
            label: 'Skip No-op Watch Updates',
            description: 'Drop watch updates that change nothing but the resource version (lists that do not use windowed views)',
            subtext: 'Saves list re-renders on busy clusters. Objects whose content changes on every update (node heartbeats, leases) are unaffected.',
            default: false
        },
        clientPoolSize: {
            type: 'number',
            label: 'Additional Connections',
            description: 'Extra K8s client connections for better parallelism (0 = just main connection). Requires context switch.',
            min: 0,
            max: 10,
            step: 1,
            default: 0
        }
    },
    ai: {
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
    },
    ui: {
        _meta: { label: 'UI', description: 'User interface settings' },
        theme: {
            type: 'enum',
            label: 'Theme',
            description: 'Color theme for the application',
            source: 'theme',
            optionsSource: 'themes',
            default: 'default-dark'
        },
        zoomLevel: {
            type: 'number',
            label: 'Zoom Level',
            description: 'UI zoom level (1.0 = 100%)',
            source: 'zoom',
            min: 0.5,
            max: 2.0,
            step: 0.05,
            default: 1.0
        },
        scrollZoomEnabled: {
            type: 'boolean',
            label: 'Scroll Zoom',
            description: 'Enable Cmd/Ctrl+Scroll to zoom in/out',
            default: false
        },
        fonts: {
            _meta: { label: 'Fonts', isNested: true },
            uiFont: {
                type: 'enum',
                label: 'UI Font',
                description: 'Font for the user interface',
                source: 'theme', // Special marker - value comes from ThemeContext
                optionsSource: 'uiFonts',
                default: 'inter'
            },
            monoFont: {
                type: 'enum',
                label: 'Monospace Font',
                description: 'Font for code, logs, and terminals',
                source: 'theme',
                optionsSource: 'monoFonts',
                default: 'jetbrains'
            }
        },
        searchDebounceMs: {
            type: 'number',
            label: 'Search Debounce',
            description: 'Delay before resource list search triggers',
            min: 0,
            max: 1000,
            step: 50,
            unit: 'ms',
            default: 150
        },
        copyFeedbackMs: {
            type: 'number',
            label: 'Copy Feedback Duration',
            description: 'How long "Copied!" feedback shows',
            min: 500,
            max: 5000,
            step: 250,
            unit: 'ms',
            default: 2000
        },
        showTabIcons: {
            type: 'boolean',
            label: 'Show Tab Icons',
            description: 'Display resource type icons in tab titles',
            default: true
        },
        largeDatasetThreshold: {
            type: 'number',
            label: 'Large Dataset Threshold',
            description: 'Show a warning banner when resource count exceeds this value',
            min: 1000,
            max: 500000,
            step: 1000,
            default: 5000
        },
        sidebar: {
            _meta: { label: 'Sidebar', isNested: true },
            layout: {
                type: 'sidebarLayout',
                label: 'Menu Layout',
                description: 'Customize which sections and items appear in the sidebar, their order, and create custom groupings.',
                default: undefined
            }
        }
    },
    debug: {
        _meta: { label: 'Debug', description: 'Developer and debugging options' },
        showDebugIcon: {
            type: 'boolean',
            label: 'Show Debug Icon',
            description: 'Show the debug log icon in the sidebar footer',
            subtext: 'When disabled, the bug icon is hidden from the bottom bar. You can still toggle debug mode via the command palette.',
            default: false
        },
        showLogSourceMarkers: {
            type: 'boolean',
            label: 'Show Log Source Markers',
            description: 'Show debug download button in log viewer',
            subtext: 'Downloads logs with markers showing how each line was fetched: [INITIAL], [STREAM], [BEFORE], [AFTER]. Useful for debugging log viewer pagination.',
            default: false
        }
    }
};

// Get sections sorted alphabetically
export const getSortedSections = () =>
    Object.keys(configSchema).sort();

// Get a field's schema by path (e.g., "logs.search.debounceMs")
const getFieldSchema = (path: string): any => {
    const parts = path.split('.');
    let current: any = configSchema;
    for (const part of parts) {
        if (!current || !current[part]) return null;
        current = current[part];
    }
    return current;
};

// Check if a value differs from default
export const isModified = (path: string, value: any) => {
    const schema = getFieldSchema(path);
    if (!schema || schema.default === undefined) return false;
    if (Array.isArray(schema.default)) {
        return JSON.stringify([...(value || [])].sort()) !== JSON.stringify([...schema.default].sort());
    }
    return value !== schema.default;
};

// Get all modified fields with their current and default values
export const getModifiedFields = (config: any) => {
    const modified: any[] = [];

    const checkFields = (schema: any, configObj: any, path = '') => {
        for (const [key, fieldSchema] of Object.entries(schema) as [string, any][]) {
            if (key === '_meta') continue;

            const currentPath = path ? `${path}.${key}` : key;
            const currentValue = configObj?.[key];

            // Check if this is a nested group
            if (fieldSchema._meta?.isNested) {
                checkFields(fieldSchema, currentValue, currentPath);
                continue;
            }

            // Check if field has a type (is a real field)
            if (fieldSchema.type && fieldSchema.default !== undefined) {
                let isDifferent;
                if (Array.isArray(fieldSchema.default)) {
                    isDifferent = currentValue !== undefined &&
                        JSON.stringify([...(currentValue || [])].sort()) !== JSON.stringify([...fieldSchema.default].sort());
                } else {
                    isDifferent = currentValue !== undefined && currentValue !== fieldSchema.default;
                }
                if (isDifferent) {
                    modified.push({
                        path: currentPath,
                        label: fieldSchema.label || key,
                        currentValue,
                        defaultValue: fieldSchema.default
                    });
                }
            }
        }
    };

    for (const [sectionKey, sectionSchema] of Object.entries(configSchema)) {
        checkFields(sectionSchema, config?.[sectionKey], sectionKey);
    }

    return modified;
};

// Search fields by label or description, returns { section: [fieldKeys] }
export const searchFields = (query: string) => {
    if (!query || query.trim() === '') return null;

    const lowerQuery = query.toLowerCase();
    const results: Record<string, string[]> = {};

    const searchInObject = (obj: any, sectionKey: string, prefix = '') => {
        for (const [key, value] of Object.entries(obj) as [string, any][]) {
            if (key === '_meta') continue;

            // Check if this is a nested group
            if (value._meta?.isNested) {
                searchInObject(value, sectionKey, `${prefix}${key}.`);
                continue;
            }

            // Check if field matches
            if (value.label || value.description) {
                const label = (value.label || '').toLowerCase();
                const description = (value.description || '').toLowerCase();
                const fieldKey = key.toLowerCase();

                if (label.includes(lowerQuery) || description.includes(lowerQuery) || fieldKey.includes(lowerQuery)) {
                    if (!results[sectionKey]) results[sectionKey] = [];
                    results[sectionKey].push(`${prefix}${key}`);
                }
            }
        }
    };

    for (const sectionKey of Object.keys(configSchema)) {
        // Also check section label
        const sectionLabel = (configSchema[sectionKey]._meta?.label || '').toLowerCase();
        if (sectionLabel.includes(lowerQuery)) {
            // Section matches - include all its fields
            results[sectionKey] = ['*'];
        } else {
            searchInObject(configSchema[sectionKey], sectionKey);
        }
    }

    return Object.keys(results).length > 0 ? results : null;
};

// Provider registry keys a field (or nested group) of a section belongs to, from its
// `providers` (field) or `_meta.providers` (group) entry. Returns [] for fields shared by
// all providers. fieldKey may be a nested path such as "bedrock.region".
export const getFieldProviders = (section: string, fieldKey: string): string[] => {
    const sectionSchema = configSchema[section];
    if (!sectionSchema) return [];
    const [first, ...rest] = fieldKey.split('.');
    const entry = sectionSchema[first];
    if (!entry) return [];
    if (entry._meta?.isNested) {
        const field = rest.length > 0 ? entry[rest.join('.')] : null;
        return field?.providers || entry._meta.providers || [];
    }
    return entry.providers || [];
};

import { defaultResourceMeterMode } from './resourceMeter';

// Configuration schema - single source of truth for property metadata
export const configSchema: Record<string, any> = {
    plugins: {
        _meta: { label: 'Plugins' }
    },
    app: {
        _meta: { label: 'App', description: 'Application information and diagnostics' },
        startup: {
            type: 'enum',
            label: 'On startup',
            description: 'Restore the last cluster and view, reopen all context tabs or choose a cluster before loading resources.',
            options: [
                { value: 'last', label: 'Last context' },
                { value: 'tabs', label: 'Restore context tabs' },
                { value: 'pick', label: 'Choose a context' },
            ],
            default: 'last'
        },
        restorePins: {
            type: 'boolean',
            label: 'Include pinned inspectors',
            description: 'Remember resource names, namespaces and identifiers on this desktop. Open each reference to check its live identity.',
            subtext: 'Shell sessions, log streams, form contents and unsaved edits are never restored.',
            default: false
        },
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
        liveLines: {
            type: 'number',
            label: 'Live line limit',
            description: 'Target lines kept per newly opened log stream. The oldest lines are trimmed in batches.',
            subtext: 'Loading all logs or fetching older pages can retain more history.',
            min: 1000,
            max: 50000,
            step: 1000,
            default: 50000
        },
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
            description: 'Deadline for the background API check when switching contexts and the manual connection test.',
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
        contextOverrides: {
            type: 'hidden',
            label: 'Context overrides',
            description: 'Change connection preferences for an individual Kubernetes context.',
            default: {}
        },
        extraKubeconfigPaths: {
            type: 'hidden',
            label: 'Additional Kubeconfig Paths',
            description: 'Extra kubeconfig files to merge contexts from',
            default: []
        }
    },
    metrics: {
        _meta: { label: 'Metrics', description: 'Defaults for contexts without a live source selection.' },
        preferredSource: {
            type: 'enum',
            label: 'Preferred metrics source',
            description: 'Auto tries the Kubernetes Metrics API first. Select a source for an individual cluster in Metrics → Settings.',
            options: [
                { value: 'auto', label: 'Auto' },
                { value: 'k8s', label: 'Kubernetes Metrics API' },
                { value: 'prometheus', label: 'Prometheus' },
                { value: 'victoriametrics', label: 'VictoriaMetrics' },
            ],
            default: 'auto',
        },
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
            effect: 'Next context switch',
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
            effect: 'New lists',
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
            effect: 'Next context switch',
            type: 'number',
            label: 'Additional Connections',
            description: 'Extra K8s client connections for better parallelism (0 = just main connection). Requires context switch.',
            min: 0,
            max: 10,
            step: 1,
            default: 0
        }
    },
    ui: {
        _meta: { label: 'Appearance', description: 'Workspace colors, scale and text' },
        compactRows: {
            type: 'boolean',
            label: 'Compact rows',
            description: 'Fit more objects in resource lists. Cells with multiple lines can still grow.',
            default: false
        },
        resourceMeterMode: {
            type: 'enum',
            label: 'CPU and memory display',
            description: 'Choose how resource lists and node topology show live usage. Values use millicores (m), cores (c) and decimal memory units.',
            options: [
                { value: 'bar', label: 'Bar and percentage' },
                { value: 'value', label: 'Current value' },
                { value: 'bar-value', label: 'Bar with value below' },
            ],
            default: defaultResourceMeterMode
        },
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

// Check if a value differs from default
export const isModified = (schema: any, value: any) => {
    if (!schema || value === undefined) return false;
    if (schema.default === undefined) return schema.type === 'sidebarLayout';
    if (Array.isArray(schema.default)) {
        return JSON.stringify([...(value || [])].sort()) !== JSON.stringify([...schema.default].sort());
    }
    return value !== schema.default;
};

// Get all modified fields with their current and default values
export const getModifiedFields = (config: any, schema = configSchema) => {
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

    for (const [sectionKey, sectionSchema] of Object.entries(schema)) {
        checkFields(sectionSchema, config?.[sectionKey], sectionKey);
    }

    return modified;
};

// Search fields by label or description, returns { section: [fieldKeys] }
export const searchFields = (query: string, schema = configSchema) => {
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
                const fieldKey = `${sectionKey}.${prefix}${key}`.toLowerCase();

                if ((sectionKey + '.' + prefix + key).toLowerCase().includes(lowerQuery) || label.includes(lowerQuery) || description.includes(lowerQuery) || fieldKey.includes(lowerQuery) || (value.subtext || '').toLowerCase().includes(lowerQuery)) {
                    if (!results[sectionKey]) results[sectionKey] = [];
                    results[sectionKey].push(`${prefix}${key}`);
                }
            }
        }
    };

    for (const sectionKey of Object.keys(schema)) {
        // Also check section label
        const sectionLabel = (schema[sectionKey]._meta?.label || '').toLowerCase();
        if (sectionLabel.includes(lowerQuery)) {
            // Section matches - include all its fields
            results[sectionKey] = ['*'];
        } else {
            searchInObject(schema[sectionKey], sectionKey);
        }
    }

    return Object.keys(results).length > 0 ? results : null;
};

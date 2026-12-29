import { splitPluginConfig, useSettingsPlugins } from '~/plugins/config';
import { desktopBridge } from '~/lib/wailsjs-adapter/desktop';
import React, { useRef, createContext, useContext, useState, useCallback, useEffect, useMemo } from 'react';
import { SetRequestCancellationEnabled, SetForceHTTP1, SetClientPoolSize, SetBulkTransport, SetLegacyEventDedupe } from 'wailsjs/go/app/App';
import { refreshBulkInfo } from '../lib/bulk/transport';
import { runBulkProbe } from '../lib/bulk/probe';
import { ResourceMeterModeContext, defaultResourceMeterMode, type ResourceMeterMode } from '~/config/resourceMeter';
import { validateConfig } from '~/lib/validation';
import type { ConnectionDefaults, ContextOverrides } from '~/utils/contextPreferences';
import type { SidebarLayoutSection } from '~/constants/menuStructure';

interface LogSearchConfig {
    debounceMs: number;
    searchOnEnter: boolean;
    useRegex: boolean;
    filterOnly: boolean;
    contextLinesBefore: number;
    contextLinesAfter: number;
}

interface LogsConfig {
    liveLines: number;
    lineWrap: boolean;
    showTimestamps: boolean;
    position: 'start' | 'end' | 'all';
    search: LogSearchConfig;
}

interface UIConfig {
    compactRows: boolean;
    resourceMeterMode: ResourceMeterMode;
    searchDebounceMs: number;
    copyFeedbackMs: number;
    scrollZoomEnabled: boolean;
    showTabIcons: boolean;
    largeDatasetThreshold: number;
    sidebar?: {
        layout?: SidebarLayoutSection[];
        excludedItems?: string[];
    };
}

interface KubernetesConfig extends ConnectionDefaults {
    contextOverrides?: ContextOverrides;
    extraKubeconfigPaths?: string[];
}

interface MetricsConfig {
    preferredSource: 'auto' | 'k8s' | 'prometheus' | 'victoriametrics';
}

interface PerformanceConfig {
    pollIntervalMs: number;
    eventCoalescerMs: number;
    enableRequestCancellation: boolean;
    forceHttp1: boolean;
    clientPoolSize: number;
    bulkTransport: 'auto' | 'off';
    viewStore: boolean;
    viewWorker: 'auto' | 'off';
    legacyEventDedupe: boolean;
}

interface DebugConfig {
    showDebugIcon: boolean;
    showLogSourceMarkers: boolean;
}

interface AppConfig {
    app: { startup: 'last' | 'tabs' | 'pick'; restorePins: boolean };
    logs: LogsConfig;
    ui: UIConfig;
    kubernetes: KubernetesConfig;
    metrics: MetricsConfig;
    performance: PerformanceConfig;
    debug: DebugConfig;
}

interface ConfigContextValue {
    config: AppConfig;
    getConfig: (path: string) => any;
    setConfig: (path: string, value: any) => void;
    updateConfig: (newConfig: AppConfig) => void;
    resetConfig: () => void;
    getConfigJson: () => string;
    defaultConfig: AppConfig;
    showConfigEditor: boolean;
    openConfigEditor: (target?: ConfigEditorTarget) => void;
    closeConfigEditor: () => void;
    // Where the last openConfigEditor call asked Settings to open (null opens the first section).
    configEditorTarget: ConfigEditorTarget | null;
}

// Deep-link target for openConfigEditor, e.g. { section: 'ai', provider: 'openai-api' }.
export interface ConfigEditorTarget {
    section?: string;
    // AI provider registry key to select in Settings → AI
    provider?: string;
}

// Accept only a plain target object; openConfigEditor is also used directly as an onClick
// handler, which passes a DOM/React event that must not be read as a target.
export const toConfigEditorTarget = (arg: unknown): ConfigEditorTarget | null => {
    if (!arg || typeof arg !== 'object' || Object.getPrototypeOf(arg) !== Object.prototype) return null;
    const { section, provider } = arg as Record<string, unknown>;
    const target: ConfigEditorTarget = {};
    if (typeof section === 'string' && section) target.section = section;
    if (typeof provider === 'string' && provider) target.provider = provider;
    return target.section || target.provider ? target : null;
};

const ConfigContext = createContext<ConfigContextValue | undefined>(undefined);

// Default configuration
const coreDefaults: AppConfig = {
    app: { startup: 'last', restorePins: false },
    logs: {
        liveLines: 50000,
        lineWrap: true,
        showTimestamps: false,
        position: 'end',
        search: {
            debounceMs: 200,
            searchOnEnter: true,
            useRegex: false,
            filterOnly: true,
            contextLinesBefore: 1,
            contextLinesAfter: 5
        }
    },
    ui: {
        compactRows: true,
        resourceMeterMode: defaultResourceMeterMode,
        // Debounce delay for resource list search (ms)
        searchDebounceMs: 150,
        // How long "Copied!" feedback shows (ms)
        copyFeedbackMs: 2000,
        // Enable Cmd/Ctrl+Scroll to zoom in/out
        scrollZoomEnabled: false,
        // Display resource type icons in tab titles
        showTabIcons: true,
        // Show warning banner when dataset exceeds this count
        largeDatasetThreshold: 5000
    },
    kubernetes: {
        // API request timeout (ms). Increase for slow clusters.
        apiTimeoutMs: 60000,
        // Poll interval for Kubernetes CPU/Memory metrics (ms)
        metricsPollIntervalMs: 30000,
        // Connection test timeout (seconds). When switching contexts, a quick
        // connectivity check is performed to fail fast if the cluster is unreachable.
        // Increase if you have high-latency clusters that need more time.
        connectionTestTimeoutSeconds: 5,
        // Default container image for node debug shell sessions
        nodeDebugImage: 'alpine:latest'
    },
    metrics: {
        // Default for contexts without a live selection. Auto tries the Metrics API first.
        preferredSource: "auto"
    },
    performance: {
        // Poll interval for performance panel (ms)
        pollIntervalMs: 1500,
        // Frame interval for resource event batching (ms). Lower = more responsive, higher = less CPU.
        eventCoalescerMs: 16,
        // Enable actual HTTP request cancellation when navigating between views.
        // Due to a Go HTTP/2 bug (golang/go#34944), cancelling requests can cause
        // performance issues. When disabled, requests complete in background
        // but stale results are ignored. Disable if experiencing slow navigation.
        enableRequestCancellation: true,
        // Force HTTP/1.1 instead of HTTP/2. HTTP/1.1 opens multiple TCP connections
        // for parallel requests, avoiding HTTP/2 flow control bottlenecks.
        // Requires context switch to take effect.
        forceHttp1: false,
        // Additional K8s client connections for better parallelism.
        // 0 = just main connection. Requires context switch.
        clientPoolSize: 0,
        // Same-origin fetch transport for heavy read calls. "auto" uses it where the
        // in-app probe passes and falls back to the normal bindings per call;
        // "off" always uses the bindings.
        bulkTransport: 'auto',
        // Windowed lists served by Go row views (default on). Falls back to the
        // normal lists when the backend has views disabled (KUBIKLES_VIEWS=0).
        viewStore: true,
        // Run the windowed-list engine in a Web Worker where the in-app probe shows it works.
        // "off" keeps the engine on the main thread. Applies to lists opened afterwards.
        viewWorker: 'auto',
        // Drop watch updates that change nothing but resourceVersion on lists that do not use windowed views.
        legacyEventDedupe: false
    },
    debug: {
        // Show debug download button in log viewer. Downloads logs with source
        // markers indicating how each line was fetched: [INITIAL], [STREAM],
        // [BEFORE], [AFTER]. Useful for debugging log viewer pagination issues.
        showDebugIcon: false,
        showLogSourceMarkers: false
    }
};

// Migrate old config structure to new
export const migrateConfig = (config: any): AppConfig => {
    const migrated: any = { ...config };
    if (config.app && typeof config.app === 'object') {
        migrated.app = { ...config.app };
        if (!['last', 'tabs', 'pick'].includes(migrated.app.startup)) delete migrated.app.startup;
        if (typeof migrated.app.restorePins !== 'boolean') delete migrated.app.restorePins;
    } else {
        delete migrated.app;
    }

    // Migrate metrics.pollIntervalMs -> kubernetes.metricsPollIntervalMs
    if (config.metrics?.pollIntervalMs !== undefined) {
        migrated.kubernetes = { ...config.kubernetes };
        if (migrated.kubernetes.metricsPollIntervalMs === undefined) {
            migrated.kubernetes.metricsPollIntervalMs = config.metrics.pollIntervalMs;
        }
        migrated.metrics = { ...config.metrics };
        delete migrated.metrics.pollIntervalMs;
        if (!Object.keys(migrated.metrics).length) delete migrated.metrics;
    }

    return migrated as AppConfig;
};

// Ignore just the invalid fields in older settings. Never turn a malformed
// tool grant into the default grant set. Inactive plugins are stored separately.
export function recoverConfig(input: Record<string, unknown>) {
    const settings = migrateConfig(input);
    const { issues } = validateConfig(settings);
    if (!issues.length) return settings;
    const next = JSON.parse(JSON.stringify(settings));
    for (const { path } of issues) {
        const [section, field] = path;
        if (typeof section !== 'string') continue;
        if (!field) {
            if (section === 'ai') next.ai = { allowedTools: [], commandAllowlist: [] };
            else delete next[section];
        } else if (next[section]) {
            if (section === 'ai' && field === 'providerBlockedTools') {
                delete next.ai.providerBlockedTools;
                next.ai.allowedTools = [];
            } else if (section === 'ai' && (field === 'allowedTools' || field === 'commandAllowlist')) next.ai[field] = [];
            else delete next[section][field];
        }
    }
    return next as AppConfig;
}

// Storage key for localStorage
const CONFIG_STORAGE_KEY = 'kubikles_settings';

// Deep merge helper
const deepMerge = (target: any, source: any): any => {
    const result = { ...target };
    for (const key of Object.keys(source)) {
        if (['__proto__', 'prototype', 'constructor'].includes(key)) continue;
        if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
            result[key] = deepMerge(result[key] || {}, source[key]);
        } else {
            result[key] = source[key];
        }
    }
    return result;
};

// Extract only values that differ from defaults (for storage)
// This ensures users get new defaults when we update them, unless they explicitly changed the value
const getDiff = (current: any, defaults: any): any => {
    const diff: any = {};
    for (const key in current) {
        const currentVal = current[key];
        const defaultVal = defaults?.[key];

        if (currentVal && typeof currentVal === 'object' && !Array.isArray(currentVal)) {
            const nestedDiff = getDiff(currentVal, defaultVal || {});
            if (Object.keys(nestedDiff).length > 0) {
                diff[key] = nestedDiff;
            }
        } else if (Array.isArray(currentVal)) {
            // For arrays of primitives (strings), sorted comparison is fine.
            // For arrays of objects, compare by JSON serialization (order matters).
            const hasObjects = currentVal.length > 0 && typeof currentVal[0] === 'object';
            if (hasObjects || key === 'extraKubeconfigPaths') {
                if (JSON.stringify(currentVal) !== JSON.stringify(defaultVal || [])) {
                    diff[key] = currentVal;
                }
            } else {
                if (JSON.stringify([...(currentVal)].sort()) !== JSON.stringify([...(defaultVal || [])].sort())) {
                    diff[key] = currentVal;
                }
            }
        } else if (currentVal !== defaultVal) {
            diff[key] = currentVal;
        }
    }
    return diff;
};

// Get nested value by path (e.g., "logs.search.debounceMs")
const getByPath = (obj: any, path: string): any => {
    return path.split('.').reduce((acc: any, part: any) => acc?.[part], obj);
};

// Set nested value by path
const setByPath = (obj: any, path: string, value: any): any => {
    const parts = path.split('.');
    if (parts.some(field => ['__proto__', 'prototype', 'constructor'].includes(field))) return obj;
    const result = JSON.parse(JSON.stringify(obj)); // Deep clone
    let current = result;
    for (let i = 0; i < parts.length - 1; i++) {
        if (!current[parts[i]]) {
            current[parts[i]] = {};
        }
        current = current[parts[i]];
    }
    current[parts[parts.length - 1]] = value;
    return result;
};

export const useConfig = (): ConfigContextValue => {
    const context = useContext(ConfigContext);
    if (!context) {
        throw new Error('useConfig must be used within a ConfigProvider');
    }
    return context;
};

export const ConfigProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const active = useSettingsPlugins();
    const defaultConfig = useMemo(() => ({
        ...coreDefaults,
        ...Object.fromEntries(active.map(p => [p.id, p.settings!.defaults])),
    }), [active]);
    // Preserve disabled settings separately, including across resets and raw editor saves.
    const dormant = useRef<Record<string, unknown>>({});

    const readConfig = useCallback((): AppConfig => {
        try {
            const saved = localStorage.getItem(CONFIG_STORAGE_KEY);
            const { visible, hidden } = splitPluginConfig(saved ? JSON.parse(saved) : {}, active);
            dormant.current = hidden;
            if (saved) return deepMerge(defaultConfig, recoverConfig(visible));
        } catch (e: any) {
            console.error('Failed to load config from localStorage:', e);
        }
        return defaultConfig;
    }, [active, defaultConfig]);
    const [config, setConfigState] = useState<AppConfig>(readConfig);

    const [showConfigEditor, setShowConfigEditor] = useState<boolean>(false);
    const [configEditorTarget, setConfigEditorTarget] = useState<ConfigEditorTarget | null>(null);

    // Each window has its own React tree but they share one settings document.
    // Keep the other windows current without echoing writes or normalising
    // settings for plugins that only run in the main window.
    const fromStorage = useRef<AppConfig | null>(desktopBridge()?.tab ? config : null);
    useEffect(() => {
        if (!desktopBridge()?.windows) return;
        const sync = (event: StorageEvent) => {
            if (event.key !== CONFIG_STORAGE_KEY && event.key !== null) return;
            const next = readConfig();
            fromStorage.current = next;
            setConfigState(next);
        };
        window.addEventListener('storage', sync);
        return () => window.removeEventListener('storage', sync);
    }, [readConfig]);

    // Persist config to localStorage (only save values that differ from defaults)
    useEffect(() => {
        if (config === fromStorage.current) return;
        fromStorage.current = null;
        try {
            const diff = { ...getDiff(config, defaultConfig), ...dormant.current };
            if (Object.keys(diff).length > 0) {
                localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(diff));
            } else {
                // No differences - remove stored config so defaults are used
                localStorage.removeItem(CONFIG_STORAGE_KEY);
            }
        } catch (e: any) {
            console.error('Failed to save config to localStorage:', e);
        }
    }, [config, defaultConfig]);

    // Sync request cancellation setting to backend
    useEffect(() => {
        const enabled = config.performance?.enableRequestCancellation ?? true;
        SetRequestCancellationEnabled(enabled).catch((err: any) => {
            console.error('Failed to set request cancellation setting:', err);
        });
    }, [config.performance?.enableRequestCancellation]);

    // Sync HTTP protocol setting to backend
    useEffect(() => {
        const forceHttp1 = config.performance?.forceHttp1 ?? false;
        SetForceHTTP1(forceHttp1).catch((err: any) => {
            console.error('Failed to set HTTP/1 setting:', err);
        });
    }, [config.performance?.forceHttp1]);

    // Sync bulk transport setting to backend and frontend transport
    useEffect(() => {
        const mode = config.performance?.bulkTransport === 'off' ? 'off' : 'auto';
        SetBulkTransport(mode)
            .then(() => refreshBulkInfo())
            .then((flipped: boolean) => {
                if (flipped && mode === 'auto') void runBulkProbe();
            })
            .catch((err: any) => {
                console.error('Failed to set bulk transport setting:', err);
            });
    }, [config.performance?.bulkTransport]);

    // Sync legacy watch-event dedupe to backend
    useEffect(() => {
        SetLegacyEventDedupe(config.performance?.legacyEventDedupe === true).catch((err: any) => {
            console.error('Failed to set legacy event dedupe setting:', err);
        });
    }, [config.performance?.legacyEventDedupe]);

    // Sync client pool size setting to backend
    useEffect(() => {
        const poolSize = config.performance?.clientPoolSize ?? 0;
        SetClientPoolSize(poolSize).catch((err: any) => {
            console.error('Failed to set client pool size:', err);
        });
    }, [config.performance?.clientPoolSize]);

    // Get a config value by path
    const getConfig = useCallback((path: string): any => {
        const value = getByPath(config, path);
        // Fall back to default if not set
        if (value === undefined) {
            return getByPath(defaultConfig, path);
        }
        return value;
    }, [config, defaultConfig]);

    // Set a config value by path
    const setConfig = useCallback((path: string, value: any): void => {
        setConfigState(prev => setByPath(prev, path, value));
    }, []);

    // Update entire config (used by config editor)
    const updateConfig = useCallback((newConfig: AppConfig): void => {
        // Merge with defaults to ensure all required fields exist
        setConfigState(deepMerge(defaultConfig, splitPluginConfig(newConfig, active).visible));
    }, [defaultConfig, active]);

    // Reset config to defaults
    const resetConfig = useCallback((): void => {
        setConfigState(defaultConfig);
    }, [defaultConfig]);

    // Get config as JSON string (for editor)
    const getConfigJson = useCallback((): string => {
        return JSON.stringify(config, null, 2);
    }, [config]);

    // Open/close config editor
    const openConfigEditor = useCallback((target?: ConfigEditorTarget): void => {
        // A new object on every call so an already open editor reacts to a repeated deep link.
        setConfigEditorTarget(toConfigEditorTarget(target));
        setShowConfigEditor(true);
    }, []);

    const closeConfigEditor = useCallback((): void => {
        setShowConfigEditor(false);
        setConfigEditorTarget(null);
    }, []);

    const value: ConfigContextValue = useMemo(() => ({
        config,
        getConfig,
        setConfig,
        updateConfig,
        resetConfig,
        getConfigJson,
        defaultConfig,
        showConfigEditor,
        openConfigEditor,
        closeConfigEditor,
        configEditorTarget
    }), [config, defaultConfig, getConfig, setConfig, updateConfig, resetConfig, getConfigJson, showConfigEditor, openConfigEditor, closeConfigEditor, configEditorTarget]);

    return (
        <ConfigContext.Provider value={value}>
            <ResourceMeterModeContext.Provider value={config.ui.resourceMeterMode}>
                {children}
            </ResourceMeterModeContext.Provider>
        </ConfigContext.Provider>
    );
};

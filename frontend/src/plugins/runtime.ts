import type { ComponentType, ReactNode } from 'react';
import type { app } from 'wailsjs/go/models';
import type { ConfigEditorTarget } from '~/context/ConfigContext';
import type { Finding } from '~/hooks/useIssueDetector';
import type { LinkIntent } from '~/lib/links/openers';
import { localDefinition } from './manifest';

export type PluginStatus = Omit<app.PluginStatus, 'convertValues' | 'local'> & {
    local?: Omit<app.LocalPluginInfo, 'convertValues'>;
    uiError?: string;
};

export interface PodFilesProps {
    podUID: string;
    storage: Record<string, import('~/lib/podFiles').ContainerStorage>;
    namespace: string;
    pod: string;
    containers: { name: string }[];
    tabId: string;
    tabContext: string;
    linkIntent?: LinkIntent;
}

export interface SettingsProps {
    config: Record<string, any>;
    onFieldChange: (path: string, value: unknown) => void;
    searchResults: Record<string, string[]> | null;
    editorTarget?: ConfigEditorTarget | null;
    focusPath?: string;
}

// Only trusted, bundled code supplies UI components. The desktop owns the
// execution of local WebAssembly and never exports a path or bridge to it.
export interface PluginUI {
    Provider?: ComponentType<{ children: ReactNode }>;
    Panel?: ComponentType;
    pages?: Record<string, ComponentType<{ isVisible: boolean }>>;
    // Preserve page-local state after the first visit, until deactivation.
    keepPagesMounted?: boolean;
    // Cross-cluster tools can remain usable while the selected context is down.
    offlinePages?: boolean;
    settings?: {
        defaults: object;
        schema: Record<string, any>;
        Section: ComponentType<SettingsProps>;
    };
    Footer?: ComponentType;
    editorValue?: {
        input: 'pem-certificates';
        Action: ComponentType<{ text: string }>;
    };
    FindingAction?: ComponentType<{ finding: Finding }>;
    PodFiles?: ComponentType<PodFilesProps>;
    IngressForwardControls?: ComponentType;
    metricBackends?: readonly ('prometheus' | 'vmsingle' | 'vmcluster')[];
}

export interface PluginDefinition {
    id?: string;
    api: { min: number; max: number };
    load: (apiVersion: number) => Promise<{ default: PluginUI }>;
}

export type PluginCatalog = Record<string, PluginDefinition | null>;
export interface PluginRuntime {
    statuses: PluginStatus[];
    active: (PluginUI & { id: string; name: string })[];
    errors: string[];
}

// The bridge advertises its wire version. Both the host and the contribution
// must understand that version before the loader is allowed to run.
export function compatible(api: PluginDefinition['api'], version: number) {
    return version === 1 && Number.isSafeInteger(api.min) && api.min >= 1 &&
        Number.isSafeInteger(api.max) && api.min <= version && version <= api.max;
}

export function bundled(load: PluginDefinition['load']): PluginDefinition {
    return { api: { min: 1, max: 1 }, load };
}

export async function loadPluginRuntime(
    getStatuses: () => Promise<PluginStatus[]>,
    catalog: PluginCatalog,
    previous?: PluginRuntime,
): Promise<PluginRuntime> {
    let statuses: PluginStatus[];
    try {
        statuses = await getStatuses();
        if (!Array.isArray(statuses) || statuses.some(p =>
            typeof p?.id !== 'string' || typeof p.name !== 'string' || typeof p.description !== 'string' ||
            typeof p.active !== 'boolean' || typeof p.enabled !== 'boolean' || typeof p.readOnlyReason !== 'string'
        ) || new Set(statuses.map(p => p.id)).size !== statuses.length) {
            throw new Error('Invalid plugin list');
        }
    } catch (err) {
        if (previous) throw err;
        return { statuses: [], active: [], errors: ['Could not load the plugin list. Restart Kubikles to retry.'] };
    }

    const results = await Promise.all(statuses.map(async status => {
        const { id, name, apiVersion, live } = status;
        const registered = Object.prototype.hasOwnProperty.call(catalog, id);
        const definition = status.local
            ? registered ? null : localDefinition(status)
            : registered ? catalog[id] : undefined;
        if (definition === null || (definition?.id !== undefined && definition.id !== id)) {
            return { error: `Invalid ${status.local ? 'local' : 'bundled'} manifest for ${name}.` };
        }
        if (!definition) return { error: `No bundled UI for ${name}.` };
        if (typeof live !== 'boolean' || !compatible(definition.api, apiVersion)) {
            return { error: `${name} is incompatible with this version of Kubikles. Check that the UI and backend match.` };
        }
        if (!status.active) return {};
        // Preserve component identity, running sessions and pending restart decisions.
        const existing = previous?.active.find(plugin => plugin.id === id);
        if (existing && (!status.local || previous?.statuses.find(p => p.id === id)?.local?.revision === status.local.revision)) {
            return { plugin: existing };
        }
        if (previous && !live) {
            return { error: `Restart Kubikles to load ${name}.` };
        }
        try {
            const { default: ui } = await definition.load(apiVersion);
            if (live && (ui.Provider || ui.settings)) {
                return { error: `${name} requires a startup-only provider or settings section.` };
            }
            return { plugin: { ...ui, id, name } };
        } catch {
            return { error: `Could not load ${name}. ${live ? 'Disable and enable it' : 'Restart Kubikles'} to retry.` };
        }
    }));
    const active = results.flatMap(result => result.plugin ? [result.plugin] : []);
    const unchanged = previous && active.length === previous.active.length &&
        active.every((plugin, i) => plugin === previous.active[i]);
    return {
        statuses: statuses.map((status, i) => ({ ...status, uiError: results[i].error })),
        active: unchanged ? previous.active : active,
        errors: results.flatMap(result => result.error ? [result.error] : []),
    };
}

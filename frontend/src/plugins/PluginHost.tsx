import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Finding } from '~/hooks/useIssueDetector';
import { GetPlugins, SetPluginEnabled, SetPluginPermission } from 'wailsjs/go/app/App';
import { desktopBridge } from '~/lib/wailsjs-adapter/desktop';
import { EventsOn } from 'wailsjs/runtime/runtime';
import { PluginBoundary } from './PluginBoundary';
import { pluginCatalog } from './catalog';
import { loadPluginRuntime, type PluginRuntime, type PluginStatus } from './runtime';

const RuntimeContext = createContext<PluginRuntime>({ statuses: [], active: [], errors: [] });
export const usePlugins = () => useContext(RuntimeContext);

export function usePluginPermission(id: string, permission: string) {
    const { statuses } = usePlugins();
    const plugin = statuses.find(status => status.id === id);
    return plugin?.active === true && !plugin.uiError && plugin.permissions?.[permission] === true;
}

interface Preferences {
    plugins: PluginStatus[];
    saving: string | null;
    error: { id: string; message: string } | null;
    change: (plugin: PluginStatus, permission?: string) => Promise<void>;
    update: (id: string, request: () => Promise<PluginStatus[]>) => Promise<void>;
}
const PreferencesContext = createContext<Preferences | null>(null);
export const usePluginPreferences = () => {
    const prefs = useContext(PreferencesContext);
    if (!prefs) throw new Error('Plugin preferences require a PluginHost');
    return prefs;
};

interface PanelState {
    open: string | null;
    show: (id: string) => void;
    toggle: (id: string) => void;
}
const PanelContext = createContext<PanelState | null>(null);
export const usePluginPanels = () => {
    const panels = useContext(PanelContext);
    if (!panels) throw new Error('Plugin panels require a PluginHost');
    return panels;
};

export function PluginHost({ runtime, children }: { runtime: PluginRuntime; children: ReactNode }) {
    const [current, setCurrent] = useState(runtime);
    useEffect(() => {
        if (!desktopBridge()?.tab) return;
        let revision = 0;
        const off = EventsOn('plugins:changed', () => {
            const latest = ++revision;
            void loadPluginRuntime(GetPlugins, pluginCatalog, runtime).then(next => {
                if (latest === revision) setCurrent(next);
            }).catch(error => console.error('Refreshing window plugins', error));
        });
        return () => { revision++; off(); };
    }, [runtime]);
    const busy = useRef(false);
    const [saving, setSaving] = useState<string | null>(null);
    const [error, setError] = useState<Preferences['error']>(null);

    // A folder rescan, installation and a switch all replace the same snapshot.
    // Serialize them so a slower response cannot undo a more recent change.
    async function update(id: string, request: () => Promise<PluginStatus[]>) {
        if (busy.current) throw new Error('Wait for the current plugin change to finish.');
        busy.current = true;
        setError(null);
        setSaving(id);
        try {
            setCurrent(await loadPluginRuntime(request, pluginCatalog, current));
        } finally {
            busy.current = false;
            setSaving(null);
        }
    }

    async function change(plugin: PluginStatus, permission?: string) {
        if (busy.current || plugin.readOnlyReason || (!plugin.enabled && plugin.uiError)) return;
        try {
            await update(plugin.id, () => permission
                ? SetPluginPermission(plugin.id, permission, !plugin.permissions?.[permission])
                : SetPluginEnabled(plugin.id, !plugin.enabled));
        } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            setError({ id: plugin.id, message: `Could not save ${plugin.name}. ${reason}` });
        }
    }

    const [open, setOpen] = useState<string | null>(null);
    const toggle = useCallback((id: string) => setOpen(current => current === id ? null : id), []);
    const panels = useMemo(() => ({ open, show: setOpen, toggle }), [open, toggle]);
    return (
        <RuntimeContext.Provider value={current}>
            <PreferencesContext.Provider value={{ plugins: current.statuses, saving, error, change, update }}>
                <PanelContext.Provider value={panels}>{children}</PanelContext.Provider>
            </PreferencesContext.Provider>
        </RuntimeContext.Provider>
    );
}

// Providers live inside the app's contexts, for the lifetime of this launch.
// Changing a preference never remounts a running plugin or the main layout.
export function PluginProviders({ children }: { children: ReactNode }) {
    return usePlugins().active.reduceRight<ReactNode>((content, { Provider }) =>
        Provider ? <Provider>{content}</Provider> : content, children);
}

export function PluginPanel() {
    const { open } = usePluginPanels();
    const plugin = usePlugins().active.find(plugin => plugin.id === open);
    return plugin?.Panel ? <PluginBoundary key={plugin.id} name={plugin.name}><plugin.Panel /></PluginBoundary> : null;
}

export function PluginFooter() {
    return usePlugins().active.map(({ id, name, Footer }) =>
        Footer && <PluginBoundary key={id} name={name}><Footer /></PluginBoundary>);
}

export function FindingActions({ finding }: { finding: Finding }) {
    return usePlugins().active.map(({ id, name, FindingAction }) =>
        FindingAction && <PluginBoundary key={id} name={name}><FindingAction finding={finding} /></PluginBoundary>);
}

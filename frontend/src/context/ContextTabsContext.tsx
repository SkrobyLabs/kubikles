import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useK8s, useK8sActions } from './K8sContext';
import { useNotification } from './NotificationContext';
import { desktopBridge, type WindowTab } from '~/lib/wailsjs-adapter/desktop';
import { EventsOn } from 'wailsjs/runtime/runtime';
import { readStartup, startupTabs, startupTabsKey, storeStartup } from '~/utils/startup';
import { useUI } from './UIContext';
import { contextColor, neighbourAfterClose, type ContextTab } from '../utils/contextTabs';

// Context tabs keep several Kubernetes contexts open at once. Each window has one
// current context. Activating a docked tab switches to it and restores its view.
// The active tab follows the current context and the active view, so switches made
// elsewhere (links, command palette) keep the tabs consistent.

interface ContextTabsValue {
    tabs: ContextTab[];
    /** Preserve the position of detached tabs for the next launch. */
    allTabs: ContextTab[];
    activeTabId: string | null;
    /** True when at least two tabs are docked in this window. */
    isMulti: boolean;
    /** Dropdown selection. `add` opens a new tab. An already open context activates its tab. */
    selectContext: (context: string, add: boolean) => void;
    activateTab: (id: string) => void;
    closeTab: (id: string) => void;
    /** Only set in a window dedicated to a single context. */
    windowContext?: string;
    detachedTabs: ContextTab[];
    openWindow?: (context: string) => void;
    redock?: (context: string) => void;
    /** Context colours distinguish both docked tabs and separate windows. */
    colorOf: (context: string | null | undefined) => string | null;
}

interface TabsState {
    tabs: ContextTab[];
    activeId: string | null;
}

const ContextTabsContext = createContext<ContextTabsValue | undefined>(undefined);

export const useContextTabs = (): ContextTabsValue => {
    const value = useContext(ContextTabsContext);
    if (!value) throw new Error('useContextTabs must be used within a ContextTabsProvider');
    return value;
};

export const ContextTabsProvider: React.FC<{ children: React.ReactNode; restore?: boolean }> = ({ children, restore = false }) => {
    const { currentContext, contexts } = useK8s();
    const { windows, tab: detached } = desktopBridge() ?? {};
    const { addNotification } = useNotification();
    const [saved] = useState(() => !detached && restore ? readStartup(startupTabsKey) : []);
    const { switchContext } = useK8sActions();
    const { activeView, setActiveView } = useUI();

    const [state, setStateRaw] = useState<TabsState>({ tabs: [], activeId: null });
    const stateRef = useRef(state);
    // Multiple native notifications can arrive in one React batch. Resolve
    // the next operation against the latest transition, even before paint.
    const setState = useCallback((update: (prev: TabsState) => TabsState) => {
        const next = update(stateRef.current);
        stateRef.current = next;
        setStateRaw(next);
    }, []);
    const activeViewRef = useRef(activeView);
    activeViewRef.current = activeView;
    const nextIdRef = useRef(1);
    const newId = useCallback(() => `ctx-tab-${nextIdRef.current++}`, []);

    // The active tab follows the current context. A context open in another tab activates that tab.
    useEffect(() => {
        if (!currentContext) return;
        setState(prev => {
            if (prev.tabs.length === 0) {
                const tabs = startupTabs(saved, contexts, currentContext, activeViewRef.current)
                    .map(tab => ({ ...tab, id: newId() }));
                return { tabs, activeId: tabs.find(tab => tab.context === currentContext)!.id };
            }
            const owner = prev.tabs.find(tab => tab.context === currentContext);
            if (owner) return owner.id === prev.activeId ? prev : { ...prev, activeId: owner.id };
            return {
                ...prev,
                tabs: prev.tabs.map(tab => tab.id === prev.activeId ? { ...tab, context: currentContext } : tab),
            };
        });
    }, [currentContext, contexts, saved, setState, newId]);

    useEffect(() => {
        if (detached) return;
        if (!restore) {
            storeStartup(startupTabsKey, []);
            return;
        }
        // A pending or rejected switch must never become the next launch target.
        if (!currentContext || !state.tabs.some(t => t.id === state.activeId && t.context === currentContext)) return;
        storeStartup(startupTabsKey, state.tabs.map(({ context, view }) => ({ context, view })));
        try { localStorage.setItem('kubikles_last_context', currentContext); } catch { /* Local storage unavailable. */ }
    }, [currentContext, restore, state, detached]);

    // The active tab follows the active view.
    useEffect(() => {
        setState(prev => {
            const active = prev.tabs.find(tab => tab.id === prev.activeId);
            if (!active || active.view === activeView) return prev;
            return { ...prev, tabs: prev.tabs.map(tab => tab === active ? { ...tab, view: activeView } : tab) };
        });
    }, [activeView, state.activeId, setState]);

    const reportWindowError = useCallback((error: unknown) => {
        addNotification({ type: 'error', title: 'Context window', message: error instanceof Error ? error.message : String(error) });
    }, [addNotification]);

    const activate = useCallback(async (tab: ContextTab) => {
        const { tabs, activeId } = stateRef.current;
        const previous = tabs.find(t => t.id === activeId);
        if (tab.id === activeId) return true;
        setState(prev => ({ ...prev, activeId: tab.id }));
        setActiveView(tab.view);
        const result = await switchContext(tab.context);
        if (!result.ok && previous) {
            if (stateRef.current.activeId !== tab.id) return false;
            setState(prev => ({ ...prev, activeId: previous.id }));
            setActiveView(previous.view);
        }
        return result.ok;
    }, [setState, setActiveView, switchContext]);

    const opening = useRef(false);
    const activateTab = useCallback((id: string) => {
        const tab = stateRef.current.tabs.find(t => t.id === id);
        if (tab && !tab.detached && !opening.current) void activate(tab);
    }, [activate]);

    // Native close and explicit redock both return the last view. A reload
    // of the main webview must also recover windows opened before it mounted.
    const initialized = !!state.activeId;
    useEffect(() => {
        if (!windows || detached || !initialized) return;
        let live = true;
        const changed = new Set<string>();
        const sync = (data: WindowTab, inWindow: boolean, select = false) => {
            const existing = stateRef.current.tabs.find(t => t.context === data.context);
            const tab = { ...data, id: existing?.id ?? newId(), detached: inWindow };
            setState(prev => ({
                ...prev,
                tabs: existing ? prev.tabs.map(t => t === existing ? tab : t) : [...prev.tabs, tab],
            }));
            if (select) void activate(tab).then(ok => {
                if (!ok) reportWindowError(`Returned ${tab.context} to the tab strip but could not switch to it.`);
            });
        };
        const opened = EventsOn('context-window:opened', (tab: WindowTab) => {
            changed.add(tab.context);
            sync(tab, true);
        });
        const closed = EventsOn('context-window:closed', (tab: WindowTab, select: boolean) => {
            changed.add(tab.context);
            sync(tab, false, select);
        });
        void windows.List().then(tabs => {
            if (live) for (const tab of tabs ?? []) if (!changed.has(tab.context)) sync(tab, true);
        }).catch(reportWindowError);
        return () => { live = false; opened(); closed(); };
    }, [windows, detached, initialized, newId, activate, setState, reportWindowError]);

    const openWindow = useCallback(async (context: string) => {
        if (!windows || detached || opening.current) return;
        const { tabs, activeId } = stateRef.current;
        const owner = tabs.find(t => t.context === context);
        const movingActive = owner?.id === activeId;
        const neighbour = movingActive ? neighbourAfterClose(tabs.filter(t => !t.detached), owner.id) : null;
        if (movingActive && !neighbour) return;
        opening.current = true;
        try {
            await windows.Open({ context, view: owner?.view ?? activeViewRef.current });
            if (neighbour && stateRef.current.activeId === owner?.id && !await activate(neighbour)) {
                // The main client could not leave this context. Undo the move.
                await windows.Redock(context);
                reportWindowError(`Could not switch to ${neighbour.context}. Kept ${context} here.`);
            }
        } catch (error) {
            reportWindowError(error);
        } finally {
            opening.current = false;
        }
    }, [windows, detached, activate, reportWindowError]);

    const redock = useCallback((context: string) => {
        void windows?.Redock(context).catch(reportWindowError);
    }, [windows, reportWindowError]);

    const addTab = useCallback((context: string) => {
        const previousId = stateRef.current.activeId;
        const tab = { id: newId(), context, view: activeViewRef.current };
        setState(prev => ({ tabs: [...prev.tabs, tab], activeId: tab.id }));
        void switchContext(context).then(result => {
            if (result.ok) return;
            setState(prev => ({
                tabs: prev.tabs.filter(t => t.id !== tab.id),
                activeId: prev.activeId === tab.id ? previousId : prev.activeId,
            }));
        });
    }, [setState, switchContext, newId]);

    const selectContext = useCallback((context: string, add: boolean) => {
        if (detached || opening.current) return;
        const owner = stateRef.current.tabs.find(tab => tab.context === context);
        if (owner?.detached) {
            void openWindow(context);
        } else if (owner) {
            activateTab(owner.id);
        } else if (add) {
            addTab(context);
        } else {
            void switchContext(context);
        }
    }, [activateTab, addTab, switchContext, openWindow, detached]);

    const closeTab = useCallback((id: string) => {
        const { tabs, activeId } = stateRef.current;
        const docked = tabs.filter(tab => !tab.detached);
        if (opening.current || docked.length <= 1) return;
        const index = tabs.findIndex(t => t.id === id);
        if (index < 0 || tabs[index].detached) return;
        const closing = tabs[index];
        if (id !== activeId) {
            setState(prev => ({ ...prev, tabs: prev.tabs.filter(t => t.id !== id) }));
            return;
        }
        const neighbour = neighbourAfterClose(docked, id)!;
        setState(prev => ({ tabs: prev.tabs.filter(t => t.id !== id), activeId: neighbour.id }));
        setActiveView(neighbour.view);
        void switchContext(neighbour.context).then(result => {
            if (result.ok) return;
            // The switch failed: Kubikles is still on the closed tab's context, so reopen that tab.
            setState(prev => {
                const restored = [...prev.tabs];
                restored.splice(Math.min(index, restored.length), 0, closing);
                return { tabs: restored, activeId: closing.id };
            });
            setActiveView(closing.view);
        });
    }, [setState, setActiveView, switchContext]);

    const tabs = useMemo(() => state.tabs.filter(t => !t.detached || t.id === state.activeId), [state]);
    const detachedTabs = useMemo(() => state.tabs.filter(t => t.detached), [state.tabs]);
    const isMulti = tabs.length > 1;
    const showColors = !!detached || state.tabs.length > 1;
    const colorOf = useCallback(
        (context: string | null | undefined) => (showColors && context ? contextColor(context) : null),
        [showColors],
    );

    const value = useMemo<ContextTabsValue>(() => ({
        tabs,
        allTabs: state.tabs,
        windowContext: detached?.context,
        detachedTabs,
        openWindow: windows && !detached ? openWindow : undefined,
        redock: windows ? redock : undefined,
        activeTabId: state.activeId,
        isMulti,
        selectContext,
        activateTab,
        closeTab,
        colorOf,
    }), [tabs, detachedTabs, windows, detached, openWindow, redock, state, isMulti, selectContext, activateTab, closeTab, colorOf]);

    return <ContextTabsContext.Provider value={value}>{children}</ContextTabsContext.Provider>;
};

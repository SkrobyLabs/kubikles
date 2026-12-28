import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useK8s, useK8sActions } from './K8sContext';
import { readStartup, startupTabs, startupTabsKey, storeStartup } from '~/utils/startup';
import { useUI } from './UIContext';
import { contextColor, neighbourAfterClose, type ContextTab } from '../utils/contextTabs';

// Context tabs keep several Kubernetes contexts open at once. Kubikles still has one
// current context: activating a tab switches to the tab's context and restores its view.
// The active tab follows the current context and the active view, so switches made
// elsewhere (links, command palette) keep the tabs consistent.

interface ContextTabsValue {
    tabs: ContextTab[];
    activeTabId: string | null;
    /** True with two or more tabs: the tab strip and the context colours show. */
    isMulti: boolean;
    /** Dropdown selection. `add` opens a new tab. An already open context activates its tab. */
    selectContext: (context: string, add: boolean) => void;
    activateTab: (id: string) => void;
    closeTab: (id: string) => void;
    /** The colour of a context, or null with one tab. */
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
    const [saved] = useState(() => restore ? readStartup(startupTabsKey) : []);
    const { switchContext } = useK8sActions();
    const { activeView, setActiveView } = useUI();

    const [state, setStateRaw] = useState<TabsState>({ tabs: [], activeId: null });
    const stateRef = useRef(state);
    stateRef.current = state;
    const setState = useCallback((update: (prev: TabsState) => TabsState) => {
        setStateRaw(prev => {
            const next = update(prev);
            stateRef.current = next;
            return next;
        });
    }, []);
    const activeViewRef = useRef(activeView);
    activeViewRef.current = activeView;
    const nextIdRef = useRef(1);
    const newId = () => `ctx-tab-${nextIdRef.current++}`;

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
    }, [currentContext, contexts, saved, setState]);

    useEffect(() => {
        if (!restore) {
            storeStartup(startupTabsKey, []);
            return;
        }
        // A pending or rejected switch must never become the next launch target.
        if (!currentContext || !state.tabs.some(t => t.id === state.activeId && t.context === currentContext)) return;
        storeStartup(startupTabsKey, state.tabs.map(({ context, view }) => ({ context, view })));
        try { localStorage.setItem('kubikles_last_context', currentContext); } catch { /* Local storage unavailable. */ }
    }, [currentContext, restore, state]);

    // The active tab follows the active view.
    useEffect(() => {
        setState(prev => {
            const active = prev.tabs.find(tab => tab.id === prev.activeId);
            if (!active || active.view === activeView) return prev;
            return { ...prev, tabs: prev.tabs.map(tab => tab === active ? { ...tab, view: activeView } : tab) };
        });
    }, [activeView, state.activeId, setState]);

    const activateTab = useCallback((id: string) => {
        const { tabs, activeId } = stateRef.current;
        const tab = tabs.find(t => t.id === id);
        const previous = tabs.find(t => t.id === activeId);
        if (!tab || id === activeId) return;
        setState(prev => ({ ...prev, activeId: id }));
        setActiveView(tab.view);
        void switchContext(tab.context).then(result => {
            if (result.ok || stateRef.current.activeId !== id || !previous) return;
            setState(prev => ({ ...prev, activeId: previous.id }));
            setActiveView(previous.view);
        });
    }, [setState, setActiveView, switchContext]);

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
    }, [setState, switchContext]);

    const selectContext = useCallback((context: string, add: boolean) => {
        const owner = stateRef.current.tabs.find(tab => tab.context === context);
        if (owner) {
            activateTab(owner.id);
        } else if (add) {
            addTab(context);
        } else {
            void switchContext(context);
        }
    }, [activateTab, addTab, switchContext]);

    const closeTab = useCallback((id: string) => {
        const { tabs, activeId } = stateRef.current;
        if (tabs.length <= 1) return;
        const index = tabs.findIndex(t => t.id === id);
        if (index < 0) return;
        const closing = tabs[index];
        if (id !== activeId) {
            setState(prev => ({ ...prev, tabs: prev.tabs.filter(t => t.id !== id) }));
            return;
        }
        const neighbour = neighbourAfterClose(tabs, id)!;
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

    const isMulti = state.tabs.length > 1;
    const colorOf = useCallback(
        (context: string | null | undefined) => (isMulti && context ? contextColor(context) : null),
        [isMulti],
    );

    const value = useMemo<ContextTabsValue>(() => ({
        tabs: state.tabs,
        activeTabId: state.activeId,
        isMulti,
        selectContext,
        activateTab,
        closeTab,
        colorOf,
    }), [state, isMulti, selectContext, activateTab, closeTab, colorOf]);

    return <ContextTabsContext.Provider value={value}>{children}</ContextTabsContext.Provider>;
};

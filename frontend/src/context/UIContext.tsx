import { usePluginPages } from '~/plugins/pages';
import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { readStartup, startupPins, startupPinsKey, storeStartup, inspectorPins } from '~/utils/startup';
import { useK8s } from './K8sContext';
import { desktopBridge } from '~/lib/wailsjs-adapter/desktop';
import { deriveTabLink, type TabLinkTarget } from '../lib/links/tabLink';

// Bottom panel tab interface
export interface BottomTab {
    needsReopen?: boolean;
    pluginId?: string;
    id: string;
    title: string;
    icon?: React.ComponentType;
    content: React.ReactNode;
    pinned?: boolean;
    context?: string | null; // null = context-independent, undefined = use current context, string = specific context
    keepAlive?: boolean;
    hasDraft?: boolean;
    actionLabel?: string;
    resourceMeta?: { kind: string; name: string; namespace?: string; uid?: string };
    /** What a Kubikles link to this tab opens. Derived from resourceMeta and actionLabel when absent. */
    linkTarget?: TabLinkTarget;
}

// Modal configuration
interface ModalConfig {
    pluginId?: string;
    title: string;
    content: React.ReactNode;
    onClose?: () => void;
    width?: string | number;
    confirmText?: string;
    confirmStyle?: string;
    onConfirm?: () => void | Promise<void>;
}

// Resource identifier for comparison source
interface ResourceIdentifier {
    kind: string;
    namespace: string;
    name: string;
    context: string;
}

// Diagnostic view parameters
export interface DiagnosticParams {
    resourceType?: string;
    namespace?: string;
    name?: string;
    initialSubject?: { kind: string; name: string; namespace?: string };
    initialAction?: { verb?: string; resource?: string; resourceName?: string; namespace?: string; apiGroup?: string };
    initialNamespace?: string;
    initialPodNames?: string[];
    initialLabelSelector?: Record<string, string>;
    initialSource?: ResourceIdentifier;
    initialTarget?: ResourceIdentifier;
}

interface DiagnosticTarget {
    view: string;
    revision: number;
    params: DiagnosticParams;
}

// Pending search result
interface PendingSearchResult {
    search: string | null;
    autoOpen: boolean;
}

// UI Context value interface
interface UIContextValue {
    // View state
    activeView: string;
    setActiveView: React.Dispatch<React.SetStateAction<string>>;

    // Bottom tabs
    bottomTabs: BottomTab[];
    setBottomTabs: React.Dispatch<React.SetStateAction<BottomTab[]>>;
    activeTabId: string | null;
    setActiveTabId: React.Dispatch<React.SetStateAction<string | null>>;

    // Tab operations
    openTab: (tab: BottomTab) => void;
    closeTab: (tabId: string) => void;
    closeOtherTabs: (tabId: string) => void;
    closeTabsToRight: (tabId: string) => void;
    closeAllTabs: () => void;
    reorderTabs: (fromIndex: number, toIndex: number) => void;
    togglePinTab: (tabId: string) => void;
    isTabStale: (tab: BottomTab) => boolean;

    // Includes requests to reopen the currently selected tab from a minimized inspector.
    inspectionRequest: number;

    // Search navigation
    pendingSearch: string | null;
    navigateWithSearch: (view: string, searchTerm: string, autoOpenDetails?: boolean) => void;
    consumePendingSearch: () => PendingSearchResult;

    // Modal state
    modal: ModalConfig | null;
    openModal: (config: ModalConfig) => void;
    closeModal: () => void;

    // Detail tabs per resource type
    getDetailTab: (resourceType: string, defaultTab: string) => string;
    setDetailTab: (resourceType: string, tab: string) => void;

    // Diagnostic views
    diagnosticTarget: DiagnosticTarget | null;
    openDiagnostic: (view: string, params?: DiagnosticParams) => void;

    // Resource comparison
    comparisonSource: ResourceIdentifier | null;
    setComparisonSource: (kind: string, namespace: string, name: string) => void;
    clearComparisonSource: () => void;
    compareWithSource: (targetKind: string, targetNamespace: string, targetName: string) => void;
}

const UIContext = createContext<UIContextValue | undefined>(undefined);

export const useUI = (): UIContextValue => {
    const context = useContext(UIContext);
    if (!context) {
        throw new Error('useUI must be used within a UIProvider');
    }
    return context;
};

export const UIProvider: React.FC<{ children: React.ReactNode; restorePins?: boolean }> = ({ children, restorePins = false }) => {
    const { currentContext, contexts, connectionError } = useK8s();

    const { available, isActive } = usePluginPages();
    const detached = desktopBridge()?.tab;
    const [requestedView, setActiveView] = useState<string>(() => detached?.view || localStorage.getItem('kubikles_active_view') || 'pods');
    const activeView = available(requestedView) ? requestedView : 'pods';
    const [bottomTabs, setBottomTabs] = useState<BottomTab[]>([]);
    const [activeTabId, setActiveTabId] = useState<string | null>(null);
    const [savedPins] = useState(() => !detached && restorePins ? readStartup(startupPinsKey) : []);
    const [hydrated, setHydrated] = useState(false);
    useEffect(() => {
        if (!currentContext || hydrated) return;
        const pins = startupPins(savedPins, contexts);
        if (pins.length) {
            setBottomTabs(prev => [...pins, ...prev]);
            setActiveTabId(prev => prev ?? pins[0].id);
        }
        setHydrated(true);
    }, [currentContext, contexts, hydrated, savedPins]);

    useEffect(() => {
        if (detached) return;
        if (!restorePins) storeStartup(startupPinsKey, []);
        else if (hydrated && contexts.length) storeStartup(startupPinsKey, inspectorPins(bottomTabs, contexts));
    }, [bottomTabs, contexts, hydrated, restorePins, detached]);
    const [inspectionRequest, requestInspection] = useState(0);
    const [pendingSearch, setPendingSearch] = useState<string | null>(null);
    const [modal, setModal] = useState<ModalConfig | null>(null);
    useEffect(() => {
        if (!connectionError) return;
        setModal(null);
        setBottomTabs(previous => previous.map(tab => tab.context === currentContext &&
            !tab.hasDraft && (tab.resourceMeta || tab.linkTarget) ? { ...tab, needsReopen: true } : tab));
    }, [connectionError, currentContext]);

    // Diagnostic view params - used when navigating to diagnostic views with pre-filled data
    const [target, setTarget] = useState<DiagnosticTarget | null>(null);
    const diagnosticTarget = target?.view === activeView ? target : null;
    useEffect(() => {
        if (target && target.view !== activeView) setTarget(null);
    }, [activeView, target]);

    // Comparison source for resource diff feature
    // Format: { kind: 'pod', namespace: 'default', name: 'nginx-xyz', context: 'my-cluster' }
    // Persists across context switches for cross-cluster comparison
    const [comparisonSource, setComparisonSourceState] = useState<ResourceIdentifier | null>(null);

    // Track active detail tab per resource type (e.g., { pod: 'metrics', node: 'basic' })
    const [detailTabByResourceType, setDetailTabByResourceType] = useState<Record<string, string>>({});

    // Track last active tab per K8s context for restoration on context switch
    const activeTabByContextRef = useRef<Record<string, string>>({});
    const previousContextRef = useRef<string>(currentContext);

    // Use ref to store pending search for reliable consumption
    // This avoids timing issues with React 18's batching
    const pendingSearchRef = useRef<string | null>(null);
    const pendingAutoOpenRef = useRef<boolean>(false);

    // Navigate to a view with a pre-filled search term
    // If autoOpenDetails is true, the first matching row will be auto-clicked
    const navigateWithSearch = useCallback((view: string, searchTerm: string, autoOpenDetails: boolean = false): void => {
        pendingSearchRef.current = searchTerm;
        pendingAutoOpenRef.current = autoOpenDetails;
        setPendingSearch(searchTerm); // Trigger re-render
        setActiveView(view);
    }, []);

    // Navigate to a diagnostic view with initial params
    const openDiagnostic = useCallback((view: string, params: DiagnosticParams = {}): void => {
        if (!available(view)) return;
        setTarget(previous => ({ view, params, revision: (previous?.revision ?? 0) + 1 }));
        setActiveView(view);
    }, [available]);

    useEffect(() => {
        if (!available('resource-diff')) setComparisonSourceState(null);
    }, [available]);

    // Set comparison source for resource diff (includes current context for cross-cluster comparison)
    const setComparisonSource = useCallback((kind: string, namespace: string, name: string): void => {
        setComparisonSourceState({ kind, namespace, name, context: currentContext });
    }, [currentContext]);

    // Clear comparison source
    const clearComparisonSource = useCallback((): void => {
        setComparisonSourceState(null);
    }, []);

    // Compare current resource with the comparison source
    const compareWithSource = useCallback((targetKind: string, targetNamespace: string, targetName: string): void => {
        if (!comparisonSource) {
            return;
        }
        const params: DiagnosticParams = {
            initialSource: {
                kind: comparisonSource.kind,
                namespace: comparisonSource.namespace,
                name: comparisonSource.name,
                context: comparisonSource.context
            },
            initialTarget: {
                kind: targetKind,
                namespace: targetNamespace,
                name: targetName,
                context: currentContext
            }
        };
        openDiagnostic('resource-diff', params);
        // Clear comparison source after use
        setComparisonSourceState(null);
    }, [comparisonSource, currentContext, openDiagnostic]);

    // Consume pending search (called by ResourceList when it mounts/updates)
    const consumePendingSearch = useCallback((): PendingSearchResult => {
        const result = pendingSearchRef.current;
        const autoOpen = pendingAutoOpenRef.current;
        pendingSearchRef.current = null;
        pendingAutoOpenRef.current = false;
        setPendingSearch(null);
        return { search: result, autoOpen };
    }, []);

    // Handle context switches - save/restore active tab per context
    useEffect(() => {
        const prevContext = previousContextRef.current;

        // Skip if context hasn't actually changed
        if (prevContext === currentContext) return;

        // Save current active tab for the previous context
        if (prevContext && activeTabId) {
            activeTabByContextRef.current[prevContext] = activeTabId;
        }

        // Find visible tabs for the new context
        // A tab is visible if: it's not stale (belongs to current context or is context-independent) OR it's pinned
        const visibleTabs = bottomTabs.filter((tab: any) => {
            const isStale = tab.context && tab.context !== currentContext;
            return !isStale || tab.pinned;
        });

        // Try to restore last active tab for this context
        const savedTabId = activeTabByContextRef.current[currentContext];
        const savedTabStillVisible = savedTabId && visibleTabs.some((t: any) => t.id === savedTabId);

        if (savedTabStillVisible) {
            // Restore the last active tab for this context
            setActiveTabId(savedTabId);
        } else if (visibleTabs.length > 0) {
            // Fall back to first visible tab
            setActiveTabId(visibleTabs[0].id);
        } else {
            // No visible tabs
            setActiveTabId(null);
        }

        // Update previous context ref
        previousContextRef.current = currentContext;
    }, [currentContext, bottomTabs, activeTabId]);

    // Remove all surfaces owned by a stopped plugin, even in other contexts.
    // Forget its requested view so re-enabling never navigates unexpectedly.
    useEffect(() => {
        if (requestedView !== activeView) setActiveView(activeView);
        if (modal?.pluginId && !isActive(modal.pluginId)) setModal(null);
        const stopped = (tab: BottomTab) => tab.pluginId && !isActive(tab.pluginId);
        if (!bottomTabs.some(stopped)) return;
        const remaining = bottomTabs.filter(tab => !stopped(tab));
        setBottomTabs(remaining);
        if (bottomTabs.some(tab => tab.id === activeTabId && stopped(tab))) {
            setActiveTabId(remaining.find(tab => !tab.context || tab.context === currentContext || tab.pinned)?.id ?? null);
        }
    }, [requestedView, activeView, isActive, modal, bottomTabs, activeTabId, currentContext]);

    // Only the main window owns the startup view. A detached view travels
    // back with its context, including when closed by the window manager.
    const hasDraft = !!detached && bottomTabs.some(tab => tab.hasDraft);
    useEffect(() => {
        if (detached) {
            void desktopBridge()?.windows.UpdateView(activeView, hasDraft).catch(error => console.error('Saving window view', error));
        } else {
            localStorage.setItem('kubikles_active_view', activeView);
        }
    }, [activeView, detached, hasDraft]);

    // Tab Management (all callbacks memoized to prevent re-renders)
    const openTab = useCallback((input: BottomTab): void => {
        const linkTarget = input.linkTarget ?? deriveTabLink(input);
        const tab = linkTarget ? { ...input, linkTarget } : input;
        setBottomTabs(prev => {
            const existingIndex = prev.findIndex((t: any) => t.id === tab.id);
            if (existingIndex >= 0) {
                // Update existing tab - preserve original context
                const newTabs = [...prev];
                newTabs[existingIndex] = {
                    ...prev[existingIndex],
                    ...tab,
                    needsReopen: !!tab.needsReopen,
                    context: prev[existingIndex].context // Keep original context
                };
                return newTabs;
            }
            // Add new tab - use explicit context if provided, otherwise current context
            // (context: null means context-independent, context: undefined means use current)
            const tabContext = 'context' in tab ? tab.context : currentContext;
            if (linkTarget?.action === 'details') {
                const restored = prev.find(t => t.id.startsWith('saved-reference/') && t.context === tabContext &&
                    t.linkTarget?.view === linkTarget.view && t.linkTarget.name === linkTarget.name &&
                    t.linkTarget.namespace === linkTarget.namespace &&
                    (!t.resourceMeta?.uid || t.resourceMeta.uid === tab.resourceMeta?.uid));
                if (restored) return prev.map(t => t === restored ? { ...tab, context: tabContext, pinned: true } : t);
            }
            return [...prev, { ...tab, context: tabContext }];
        });
        setActiveTabId(tab.id);
        requestInspection(n => n + 1);
    }, [currentContext]);

    const togglePinTab = useCallback((tabId: string): void => {
        setBottomTabs(prev => {
            const newTabs = prev.map((t: any) =>
                t.id === tabId ? { ...t, pinned: !t.pinned } : t
            );
            // Sort: pinned tabs first, then unpinned (preserve order within each group)
            const pinned = newTabs.filter((t: any) => t.pinned);
            const unpinned = newTabs.filter((t: any) => !t.pinned);
            return [...pinned, ...unpinned];
        });
    }, []);

    const openTabs = useRef(bottomTabs);
    openTabs.current = bottomTabs;
    const withDraftCheck = useCallback((closing: (tab: BottomTab, index: number, all: BottomTab[]) => boolean, proceed: () => void) => {
        const drafts = openTabs.current.filter((tab, index, all) => !tab.pinned && tab.hasDraft && closing(tab, index, all));
        if (!drafts.length) { proceed(); return; }
        setModal({
            title: drafts.length === 1 ? 'Discard unsaved draft?' : 'Discard unsaved drafts?',
            content: <ul>{drafts.map(tab => <li key={tab.id}>{[tab.context,tab.resourceMeta?.namespace,tab.title].filter(Boolean).join(' / ')}</li>)}</ul>,
            confirmText: 'Discard and close',
            onConfirm: () => { setModal(null); proceed(); },
        });
    }, []);

    const closeTab = useCallback((tabId: string): void => withDraftCheck(tab => tab.id === tabId, () => {
        setBottomTabs(prev => {
            // Don't close pinned tabs
            const tab = prev.find((t: any) => t.id === tabId);
            if (tab?.pinned) return prev;

            const closingIndex = prev.findIndex((t: any) => t.id === tabId);
            const newTabs = prev.filter((t: any) => t.id !== tabId);

            // Update active tab if we're closing the active one
            setActiveTabId(currentActive => {
                if (currentActive !== tabId) return currentActive;
                if (newTabs.length === 0) return null;
                // Try to select the tab to the left, otherwise the one that took its place
                const newIndex = Math.min(closingIndex - 1, newTabs.length - 1);
                return newTabs[Math.max(0, newIndex)]?.id || null;
            });

            return newTabs;
        });
    }), [withDraftCheck]);

    const closeOtherTabs = useCallback((tabId: string): void => withDraftCheck(tab => tab.id !== tabId, () => {
        setBottomTabs(prev => prev.filter((t: any) => t.id === tabId || t.pinned));
        setActiveTabId(tabId);
    }), [withDraftCheck]);

    const closeTabsToRight = useCallback((tabId: string): void => withDraftCheck(
        (_, i, all) => i > all.findIndex(tab => tab.id === tabId), () => {
        setBottomTabs(prev => {
            const index = prev.findIndex((t: any) => t.id === tabId);
            if (index === -1) return prev;
            // Keep tabs to the left (including current) + any pinned tabs to the right
            const leftTabs = prev.slice(0, index + 1);
            const rightPinned = prev.slice(index + 1).filter((t: any) => t.pinned);
            return [...leftTabs, ...rightPinned];
        });
    }), [withDraftCheck]);

    const closeAllTabs = useCallback((): void => withDraftCheck(() => true, () => {
        setBottomTabs(prev => prev.filter((t: any) => t.pinned));
    }), [withDraftCheck]);

    const openModal = useCallback((config: ModalConfig): void => {
        setModal(config);
    }, []);

    const closeModal = useCallback((): void => {
        setModal(null);
    }, []);

    // Get the active detail tab for a resource type, with fallback to default
    const getDetailTab = useCallback((resourceType: string, defaultTab: string): string => {
        return detailTabByResourceType[resourceType] || defaultTab;
    }, [detailTabByResourceType]);

    // Set the active detail tab for a resource type
    const setDetailTab = useCallback((resourceType: string, tab: string): void => {
        setDetailTabByResourceType(prev => ({
            ...prev,
            [resourceType]: tab
        }));
    }, []);

    const reorderTabs = useCallback((fromIndex: number, toIndex: number): void => {
        setBottomTabs(prev => {
            const newTabs = [...prev];
            const [removed] = newTabs.splice(fromIndex, 1);
            newTabs.splice(toIndex, 0, removed);
            return newTabs;
        });
    }, []);

    // Check if a tab is stale (belongs to a different context)
    const isTabStale = useCallback((tab: BottomTab): boolean => {
        return tab.context !== null && tab.context !== undefined && tab.context !== currentContext;
    }, [currentContext]);

    // Memoize context value to prevent unnecessary re-renders of consumers
    // Note: activeMenuId moved to MenuContext for better performance
    const value: UIContextValue = useMemo(() => ({
        activeView,
        setActiveView,
        bottomTabs,
        setBottomTabs,
        activeTabId,
        setActiveTabId,
        openTab,
        closeTab,
        closeOtherTabs,
        closeTabsToRight,
        closeAllTabs,
        reorderTabs,
        togglePinTab,
        isTabStale,
        inspectionRequest,
        pendingSearch,
        navigateWithSearch,
        consumePendingSearch,
        modal,
        openModal,
        closeModal,
        getDetailTab,
        setDetailTab,
        diagnosticTarget,
        openDiagnostic,
        comparisonSource,
        setComparisonSource,
        clearComparisonSource,
        compareWithSource
    }), [
        activeView,
        bottomTabs,
        activeTabId,
        openTab,
        closeTab,
        closeOtherTabs,
        closeTabsToRight,
        closeAllTabs,
        reorderTabs,
        togglePinTab,
        isTabStale,
        inspectionRequest,
        pendingSearch,
        navigateWithSearch,
        consumePendingSearch,
        modal,
        openModal,
        closeModal,
        getDetailTab,
        setDetailTab,
        diagnosticTarget,
        openDiagnostic,
        comparisonSource,
        setComparisonSource,
        clearComparisonSource,
        compareWithSource
    ]);

    return (
        <UIContext.Provider value={value}>
            {children}
        </UIContext.Provider>
    );
};

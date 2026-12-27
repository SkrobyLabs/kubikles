import React, { useState, useRef, useEffect, useCallback } from 'react';
import { TabActiveContext } from '../shared/log-viewer/TabActiveContext';
import { BookmarkIcon } from '@heroicons/react/24/solid';
import { PencilSquareIcon, ShareIcon, DocumentTextIcon, CommandLineIcon, FolderIcon, LinkIcon } from '@heroicons/react/24/outline';
import { PluginBoundary } from '~/plugins/PluginBoundary';
import { TabIdContext } from '~/context/TabIdContext';
import { requestOpenLocal, requestTabCopy } from '~/lib/links/bus';
import { LINK_SHORTCUT_LABEL } from '~/lib/links/shortcut';
import { tabLinkAttrs } from '~/lib/links/capture';
import { useConfig } from '~/context';
import { getTabIcon } from '~/utils/resourceIcons';

// Map action labels to icons
const actionIconMap: Record<string, any> = {
    'Edit': PencilSquareIcon,
    'Deps': ShareIcon,
    'Logs': DocumentTextIcon,
    'Shell': CommandLineIcon,
    'Files': FolderIcon,
};

interface ContextMenuState {
    x: number;
    y: number;
    maxHeight: number;
    tabId: string;
    index: number;
}

const getClampedContextMenuPosition = (clientX: number, clientY: number) => {
    const margin = 8;
    const estimatedWidth = 180;
    const estimatedHeight = 220;
    const x = Math.max(margin, Math.min(clientX, window.innerWidth - estimatedWidth - margin));
    const y = Math.max(margin, Math.min(clientY, window.innerHeight - estimatedHeight - margin));

    return {
        x,
        y,
        maxHeight: Math.max(48, window.innerHeight - y - margin),
    };
};

interface BottomPanelProps {
    tabs: any[];
    activeTabId: string | null;
    onTabChange: (tabId: string) => void;
    onTabClose: (tabId: string) => void;
    onCloseOthers?: (tabId: string) => void;
    onCloseToRight?: (tabId: string) => void;
    onCloseAll?: () => void;
    onReorder?: (fromIndex: number, toIndex: number) => void;
    onTogglePin?: (tabId: string) => void;
    isTabStale?: (tab: any) => boolean;
    /** Colour marker of the tab's context; null hides it (one context tab). */
    contextColorOf?: (context: string | null | undefined) => string | null;
    height?: string;
    tools?: React.ReactNode;
    minimized?: boolean;
}

export default function BottomPanel({
    tabs,
    activeTabId,
    onTabChange,
    onTabClose,
    onCloseOthers,
    onCloseToRight,
    onCloseAll,
    onReorder,
    onTogglePin,
    isTabStale,
    contextColorOf,
    tools,
    minimized = false,
    height = '40%'
}: BottomPanelProps) {
    // Filter out stale tabs unless they are pinned
    const visibleTabs = tabs.filter((tab: any) => !isTabStale?.(tab) || tab.pinned);
    const activeTabIsVisible = activeTabId ? visibleTabs.some((tab: any) => tab.id === activeTabId) : true;
    const { getConfig } = useConfig();
    const showTabIcons = getConfig('ui.showTabIcons');

    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
    const [dropTarget, setDropTarget] = useState<number | null>(null);
    const contextMenuRef = useRef<HTMLDivElement | null>(null);
    const tabRefs = useRef<Record<string, HTMLDivElement | null>>({});
    const scrollPositions = useRef<Record<string, number>>({});
    const contentRefs = useRef<Record<string, HTMLDivElement | null>>({});

    // Track scroll position continuously via capture (works even for non-keepAlive tabs
    // that unmount — we already have the latest position saved before unmount happens)
    const handleScrollCapture = useCallback((tabId: string, e: React.UIEvent) => {
        const target = e.target as HTMLElement;
        if (target.scrollTop > 0) {
            scrollPositions.current[tabId] = target.scrollTop;
        }
    }, []);

    // Restore scroll position when a tab becomes active (content may remount asynchronously)
    useEffect(() => {
        if (!activeTabId) return;
        const saved = scrollPositions.current[activeTabId];
        if (!saved) return;

        const container = contentRefs.current[activeTabId];
        if (!container) return;

        // Retry a few times — non-keepAlive tabs remount and content may render asynchronously
        let attempts = 0;
        const tryRestore = () => {
            const scrollables = container.querySelectorAll<HTMLElement>('*');
            for (const el of scrollables) {
                if (el.scrollHeight > el.clientHeight + 1) {
                    el.scrollTop = saved;
                    if (el.scrollTop > 0) return; // success
                }
            }
            if (++attempts < 5) requestAnimationFrame(tryRestore);
        };
        requestAnimationFrame(tryRestore);
    }, [activeTabId]);

    // Scroll active tab header into view when it changes
    useEffect(() => {
        if (activeTabId && tabRefs.current[activeTabId]) {
            tabRefs.current[activeTabId].scrollIntoView({
                behavior: 'smooth',
                block: 'nearest',
                inline: 'nearest'
            });
        }
    }, [activeTabId]);

    // Keep the selected tab aligned with the filtered header list. Without this,
    // hidden stale tabs can still render content while no visible tab is selected.
    useEffect(() => {
        if (!activeTabId || activeTabIsVisible || visibleTabs.length === 0) return;
        onTabChange(visibleTabs[0].id);
    }, [activeTabId, activeTabIsVisible, visibleTabs, onTabChange]);

    // Close context menu on click outside
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
                setContextMenu(null);
            }
        };
        if (contextMenu) {
            document.addEventListener('mousedown', handleClickOutside);
            return () => document.removeEventListener('mousedown', handleClickOutside);
        }
    }, [contextMenu]);

    // Close context menu on escape
    useEffect(() => {
        const handleEscape = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setContextMenu(null);
        };
        if (contextMenu) {
            document.addEventListener('keydown', handleEscape);
            return () => document.removeEventListener('keydown', handleEscape);
        }
    }, [contextMenu]);

    const handleContextMenu = (e: React.MouseEvent, tabId: string, index: number) => {
        e.preventDefault();
        const position = getClampedContextMenuPosition(e.clientX, e.clientY);
        setContextMenu({
            x: position.x,
            y: position.y,
            maxHeight: position.maxHeight,
            tabId,
            index
        });
    };

    const handleDragStart = (e: React.DragEvent, index: number) => {
        setDraggedIndex(index);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', index.toString());
        // Add slight delay to allow drag image to form
        requestAnimationFrame(() => {
            (e.target as HTMLElement).style.opacity = '0.5';
        });
    };

    const handleDragEnd = (e: React.DragEvent) => {
        (e.target as HTMLElement).style.opacity = '1';
        setDraggedIndex(null);
        setDropTarget(null);
    };

    const handleDragOver = (e: React.DragEvent, index: number) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (draggedIndex !== null && draggedIndex !== index) {
            setDropTarget(index);
        }
    };

    const handleDragLeave = () => {
        setDropTarget(null);
    };

    const handleDrop = (e: React.DragEvent, toIndex: number) => {
        e.preventDefault();
        if (draggedIndex !== null && draggedIndex !== toIndex && onReorder) {
            // Prevent dragging between pinned and unpinned sections
            const draggedTab = visibleTabs[draggedIndex];
            const targetTab = visibleTabs[toIndex];
            if (draggedTab?.pinned === targetTab?.pinned) {
                onReorder(tabs.indexOf(draggedTab), tabs.indexOf(targetTab));
            }
        }
        setDraggedIndex(null);
        setDropTarget(null);
    };

    const menuAction = (action: string) => {
        if (!contextMenu) return;
        const { tabId, index } = contextMenu;

        switch (action) {
            case 'pin':
                onTogglePin?.(tabId);
                break;
            case 'close':
                onTabClose(tabId);
                break;
            case 'closeOthers':
                onCloseOthers?.(tabId);
                break;
            case 'closeRight':
                onCloseToRight?.(tabId);
                break;
            case 'closeAll':
                onCloseAll?.();
                break;
            case 'copyLink':
                requestTabCopy(tabId, tabRefs.current[tabId]);
                break;
        }
        setContextMenu(null);
    };

    if (!tabs.length) return null;

    const isLastTab = !!(contextMenu && contextMenu.index === visibleTabs.length - 1);
    const isOnlyTab = visibleTabs.length === 1;
    const selected = visibleTabs.find((tab: any) => tab.id === activeTabId);
    function closeFromKeyboard(id: string) {
        onTabClose(id);
        requestAnimationFrame(() => {
            // Leave focus in a draft confirmation or a restored list if the
            // close path has already moved it.
            if (tabRefs.current[id] || document.activeElement !== document.body) return;
            document.querySelector<HTMLButtonElement>('.inspection-tab [aria-selected="true"]')?.focus();
        });
    }
    const contextMenuTab = contextMenu ? visibleTabs.find((t: any) => t.id === contextMenu.tabId) : null;

    return (
        <div
            className="inspection-panel bg-surface flex flex-col min-w-0"
            style={{ height: height }}
        >
            <div className="inspection-header">
            <div className="flex items-stretch flex-1 min-w-0 overflow-x-auto" role="tablist" aria-label="Inspector tabs">
                {visibleTabs.map((tab: any, index: number) => {
                    const stale = isTabStale?.(tab);
                    const markerColor = contextColorOf?.(tab.context) ?? null;
                    return (
                        <div
                            key={tab.id}
                            ref={(el) => { tabRefs.current[tab.id] = el; }}
                            draggable
                            onDragStart={(e) => handleDragStart(e, index)}
                            onDragEnd={handleDragEnd}
                            onDragOver={(e) => handleDragOver(e, index)}
                            onDragLeave={handleDragLeave}
                            onDrop={(e) => handleDrop(e, index)}
                            onContextMenu={(e) => handleContextMenu(e, tab.id, index)}
                            onAuxClick={(e) => {
                                // Middle-click to close tab (button 1 is middle mouse button)
                                if (e.button === 1 && !tab.pinned) {
                                    e.preventDefault();
                                    onTabClose(tab.id);
                                }
                            }}
                            className={`
                                inspection-tab flex items-center text-xs font-medium cursor-pointer border-r border-border max-w-[250px]
                                ${stale
                                    ? 'bg-amber-900/20 text-amber-400/70 border-b-2 border-b-amber-500/50'
                                    : tab.id === activeTabId
                                        ? 'bg-surface text-primary border-b-2 border-b-primary'
                                        : 'text-gray-400 hover:text-text hover:bg-surface'
                                }
                                ${dropTarget === index ? 'border-l-2 border-l-primary' : ''}
                                ${draggedIndex === index ? 'opacity-50' : ''}
                                transition-colors
                            `}
                            onClick={() => onTabChange(tab.id)}
                            role="presentation"
                            style={markerColor ? { boxShadow: `inset 4px 0 0 ${markerColor}` } : undefined}
                            data-context-color={markerColor ?? undefined}
                            title={stale ? `From context: ${tab.context} (read-only)` : markerColor ? `Context: ${tab.context}` : undefined}
                            {...tabLinkAttrs(tab.id)}
                        >
                            <button type="button" role="tab" aria-selected={tab.id === activeTabId}
                                tabIndex={tab.id === activeTabId || (!activeTabId && index === 0) ? 0 : -1}
                                aria-keyshortcuts={tab.pinned ? undefined : 'Delete'}
                                onKeyDown={event => {
                                    if (!tab.pinned && event.key === 'Delete') {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        closeFromKeyboard(tab.id);
                                        return;
                                    }
                                    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
                                    event.preventDefault();
                                    event.stopPropagation();
                                    const count = visibleTabs.length;
                                    const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 :
                                        (index + (event.key === 'ArrowRight' ? 1 : -1) + count) % count;
                                    const id = visibleTabs[next].id;
                                    onTabChange(id);
                                    tabRefs.current[id]?.querySelector<HTMLButtonElement>('[role=tab]')?.focus();
                                }}>
                                {tab.pinned && (
                                    <BookmarkIcon className="h-3 w-3 mr-1.5 text-primary shrink-0" title="Pinned" />
                                )}
                                {stale && (
                                    <span className="mr-1.5 text-amber-400" title="Stale - different context">⚠</span>
                                )}
                                {showTabIcons && (() => {
                                    const TabIcon = tab.icon || getTabIcon(tab.id);
                                    const ActionIcon = tab.actionLabel ? actionIconMap[tab.actionLabel] : null;
                                    return (
                                        <>
                                            {TabIcon && <TabIcon className="h-3.5 w-3.5 mr-1 shrink-0 opacity-70" />}
                                            {ActionIcon && <ActionIcon className="h-3 w-3 mr-1.5 shrink-0 opacity-50" />}
                                        </>
                                    );
                                })()}
                                <span className={`truncate flex-1 mr-2 select-none ${stale ? 'line-through opacity-70' : ''}`}>
                                    {tab.hasDraft && <span className="inspection-warning" title="Unsaved draft">● </span>}
                                    {!showTabIcons && tab.actionLabel ? `${tab.actionLabel}: ${tab.title}` : tab.title}
                                </span>
                            </button>
                            {!tab.pinned && (
                                <span aria-hidden="true" title={`Close ${tab.title}`}
                                    onClick={event => { event.stopPropagation(); onTabClose(tab.id); }}
                                    className="inspection-tab-close text-gray-500 hover:text-red-400">✕</span>
                            )}
                        </div>
                    );
                })}
            </div>
            {selected && !selected.pinned && <button key={selected.id} type="button" className="inspection-key-close"
                aria-label={`Close ${selected.title}`} onClick={() => closeFromKeyboard(selected.id)}>
                Close tab
            </button>}
            {tools}
            </div>
            {/* Render strategy based on tab.keepAlive:
                - keepAlive: true  -> always mounted, use CSS display to hide (Terminal, LogViewer)
                - hasDraft: true -> keep unsaved changes in memory until saved or discarded
                Other tabs only mount while selected
            */}
            <div className="flex-1 overflow-hidden relative">
                {tabs.map((tab) => {
                    const isVisible = visibleTabs.some((visibleTab: any) => visibleTab.id === tab.id);
                    const selected = isVisible && tab.id === activeTabId;
                    const isActive = selected && !minimized;
                    // keepAlive tabs stay mounted, others only render when active
                    if (!tab.keepAlive && !tab.hasDraft && !selected) return null;
                    return (
                        <div
                            key={tab.id}
                            ref={(el) => { contentRefs.current[tab.id] = el; }}
                            className="absolute inset-0 h-full w-full"
                            style={{ display: isActive ? 'block' : 'none' }}
                            data-selectable-region
                            tabIndex={-1}
                            onScrollCapture={(e) => handleScrollCapture(tab.id, e)}
                            {...tabLinkAttrs(tab.id)}
                        >
                            <TabIdContext.Provider value={tab.id}>
                                <TabActiveContext.Provider value={isActive}>
                                    {tab.needsReopen ? <ReopenRequired tab={tab} /> : tab.pluginId
                                        ? <PluginBoundary name={tab.title}>{tab.content}</PluginBoundary>
                                        : tab.content}
                                </TabActiveContext.Provider>
                            </TabIdContext.Provider>
                        </div>
                    );
                })}
            </div>

            {/* Context Menu */}
            {contextMenu && (
                <div
                    ref={contextMenuRef}
                    className="fixed bg-surface border border-border rounded shadow-lg py-1 z-50 min-w-[160px]"
                    style={{ left: contextMenu.x, top: contextMenu.y, maxHeight: contextMenu.maxHeight, overflowY: 'auto' }}
                >
                    <button
                        className="w-full px-3 py-1.5 text-left text-xs hover:bg-background text-text flex items-center gap-2"
                        onClick={() => menuAction('pin')}
                    >
                        <BookmarkIcon className="h-3 w-3" />
                        {contextMenuTab?.pinned ? 'Unpin Tab' : 'Pin Tab'}
                    </button>
                    <button
                        className={`w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 ${contextMenuTab?.linkTarget ? 'hover:bg-background text-text' : 'text-gray-500 cursor-not-allowed'}`}
                        onClick={() => contextMenuTab?.linkTarget && menuAction('copyLink')}
                        disabled={!contextMenuTab?.linkTarget}
                        title={contextMenuTab?.linkTarget
                            ? `Copy a Kubikles link to this tab (or point at it and press ${LINK_SHORTCUT_LABEL})`
                            : 'A link cannot reopen this tab: it does not show one object of a list.'}
                    >
                        <LinkIcon className="h-3 w-3" />
                        Copy Kubikles Link
                    </button>
                    <div className="border-t border-border my-1" />
                    <button
                        className={`w-full px-3 py-1.5 text-left text-xs hover:bg-background ${contextMenuTab?.pinned ? 'text-gray-500 cursor-not-allowed' : 'text-text'}`}
                        onClick={() => !contextMenuTab?.pinned && menuAction('close')}
                        disabled={contextMenuTab?.pinned}
                    >
                        Close
                    </button>
                    <button
                        className={`w-full px-3 py-1.5 text-left text-xs hover:bg-background ${isOnlyTab ? 'text-gray-500 cursor-not-allowed' : 'text-text'}`}
                        onClick={() => !isOnlyTab && menuAction('closeOthers')}
                        disabled={isOnlyTab}
                    >
                        Close Other Tabs
                    </button>
                    <button
                        className={`w-full px-3 py-1.5 text-left text-xs hover:bg-background ${isLastTab ? 'text-gray-500 cursor-not-allowed' : 'text-text'}`}
                        onClick={() => !isLastTab && menuAction('closeRight')}
                        disabled={isLastTab}
                    >
                        Close Tabs to Right
                    </button>
                    <div className="border-t border-border my-1" />
                    <button
                        className="w-full px-3 py-1.5 text-left text-xs hover:bg-background text-text"
                        onClick={() => menuAction('closeAll')}
                    >
                        Close All Tabs
                    </button>
                </div>
            )}
        </div>
    );
}

function ReopenRequired({ tab }: { tab: import('~/context/UIContext').BottomTab }) {
    const target = tab.linkTarget;
    const saved = tab.id.startsWith('saved-reference/');
    return <div className="p-4">
        <h3 className="text-sm font-semibold">Reopen {tab.title}</h3>
        <p className="inspection-message">{saved
            ? `Saved reference · ${tab.context} · ${target?.kind} · ${target?.namespace || 'Cluster scope'}`
            : 'The connection was lost. Select this resource in the refreshed list to check its current identity.'}</p>
        {saved && <p className="inspection-message">{tab.resourceMeta?.uid
            ? `Check UID ${tab.resourceMeta.uid} against the live resource before opening.`
            : 'Only the name was saved. The current object may have been replaced.'}</p>}
        {target && tab.context && <button type="button" className="workspace-control" onClick={() => requestOpenLocal({
            target: 'tab', cluster: { context: tab.context! }, view: target.view,
            namespaces: target.namespace ? [target.namespace] : undefined,
            resource: { kind: target.kind, namespace: target.namespace, name: target.name, uid: tab.resourceMeta?.uid }, action: 'details',
        })}>Open current details</button>}
    </div>;
}

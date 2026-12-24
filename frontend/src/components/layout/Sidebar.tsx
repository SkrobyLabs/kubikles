import React, { useState, useEffect, useMemo, useRef } from 'react';
import { ClipboardSetText, Environment } from 'wailsjs/runtime/runtime';
import { isInServerMode } from '~/lib/wailsjs-adapter/runtime/runtime';
import { isMacPlatform } from '~/utils/platform';
import appIcon from '~/assets/images/appicon.svg';
import {
    ChevronDownIcon,
    ChevronRightIcon,
    PuzzlePieceIcon,
    Cog6ToothIcon,
    ChartBarIcon,
    BugAntIcon,
    SparklesIcon,
    WrenchScrewdriverIcon,
    MagnifyingGlassIcon,
    XMarkIcon,
    DevicePhoneMobileIcon,
    InformationCircleIcon,
} from '@heroicons/react/24/outline';
import ContextManager from './ContextManager';
import { useConfig, useK8s, useNotification } from '~/context';
import { useAIChat } from '~/context';
import {
    ALL_MENU_ITEMS,
    DEFAULT_MENU_SECTIONS,
    reconcileLayout,
    type SidebarLayoutSection,
} from '~/constants/menuStructure';
import { usePerformancePanel } from '~/hooks/usePerformancePanel';
import { useDebugLogs } from '~/hooks/useDebugLogs';
import SearchSelect from '../shared/SearchSelect';
import Logger from '~/utils/Logger';
import { GetVersionInfo, IsDebugClusterEnabled } from 'wailsjs/go/app/App';
import DebugClusterPanel from './DebugClusterPanel';
import OpenLinkButton from '../links/OpenLinkButton';
import LinkBoundary from '../links/LinkBoundary';
import { contextLinkAttrs, menuLinkAttrs } from '~/lib/links/capture';
import { filterCRDGroups, filterSidebarGroups, matchesSidebarSearch } from './sidebarSearch';
import LinkPhoneDialog from '../companion/LinkPhoneDialog';

interface VersionInfo {
    version?: string;
    commit?: string;
    isDirty?: boolean;
}

interface SidebarProps {
    activeView: string;
    onViewChange: (viewId: string) => void;
    contexts: string[];
    currentContext: string;
    onContextChange: (ctx: string) => void;
    /** Ctrl or Shift selection in the context dropdown: open the context in a new context tab. */
    onContextAdd?: (ctx: string) => void;
    onContextSelectorOpen?: () => void;
    /** Colour of the current context, shown on the left edge with two or more context tabs. */
    contextColor?: string | null;
}

// Context options carry link markers: pointing at one and pressing the link shortcut links that context.
const contextOptionAttributes = (option: string) => contextLinkAttrs(option);

export default function Sidebar({
    activeView,
    onViewChange,
    contexts,
    currentContext,
    onContextChange,
    onContextAdd,
    onContextSelectorOpen,
    contextColor = null,
}: SidebarProps) {
    const { openConfigEditor, config, setConfig } = useConfig();
    const { isOpen: aiOpen, togglePanel: toggleAI, providerAvailable } = useAIChat();
    const { openPerformancePanel } = usePerformancePanel();
    const { toggleDebug } = useDebugLogs();
    const isServerMode = isInServerMode();
    const { addNotification } = useNotification();
    // Version info
    const [versionInfo, setVersionInfo] = useState<VersionInfo | null>(null);
    const [isMac, setIsMac] = useState(() => isMacPlatform());
    const fullVersion = `${versionInfo?.commit || versionInfo?.version || 'dev'}${versionInfo?.isDirty ? ' (modified)' : ''}`;
    const copyVersion = async () => {
        try {
            const copied = await ClipboardSetText(fullVersion);
            if (copied === false) throw new Error('Clipboard unavailable');
            addNotification({ type: 'success', message: 'Version copied to clipboard', duration: 2000 });
        } catch {
            addNotification({ type: 'error', message: 'Unable to copy version to clipboard' });
        }
    };
    const [debugClusterEnabled, setDebugClusterEnabled] = useState(false);
    const [showContextManager, setShowContextManager] = useState(false);
    const [showLinkPhone, setShowLinkPhone] = useState(false);
    const [menuSearch, setMenuSearch] = useState('');

    useEffect(() => {
        GetVersionInfo().then(setVersionInfo).catch(() => {});
        Environment().then((env: any) => setIsMac(env.platform === 'darwin')).catch(() => {});
        IsDebugClusterEnabled().then((v: boolean) => setDebugClusterEnabled(v)).catch(() => {});
    }, []);
    const activeItemRef = useRef<HTMLButtonElement | null>(null);

    // Scroll active menu item into view when it changes
    useEffect(() => {
        if (activeItemRef.current) {
            activeItemRef.current.scrollIntoView({
                behavior: 'smooth',
                block: 'nearest',
            });
        }
    }, [activeView]);

    // CRDs from context (shared with owner resolution)
    const { crds, crdsLoading, ensureCRDsLoaded } = useK8s();
    // Track which CRD groups are expanded (collapsed by default)
    const [expandedCRDGroups, setExpandedCRDGroups] = useState<Record<string, boolean>>(() => {
        try {
            const saved = localStorage.getItem('kubikles_expanded_crd_groups');
            return saved ? JSON.parse(saved) : {};
        } catch {
            return {};
        }
    });

    // Fetch CRDs when context changes (if section is open) or when section opens
    useEffect(() => {
        if (!collapsedGroups['Custom Resources'] && currentContext) {
            ensureCRDsLoaded();
        }
    }, [currentContext]);

    // Save expanded CRD groups state
    useEffect(() => {
        localStorage.setItem('kubikles_expanded_crd_groups', JSON.stringify(expandedCRDGroups));
    }, [expandedCRDGroups]);

    // Group CRDs by API group
    const crdGroups = useMemo(() => {
        const groups: Record<string, any[]> = {};
        for (const crd of crds) {
            const group = crd.spec?.group || 'unknown';
            if (!groups[group]) {
                groups[group] = [];
            }
            // Get storage version
            const versions = crd.spec?.versions || [];
            const storageVersion = versions.find((v: any) => v.storage)?.name || versions[0]?.name || 'v1';

            groups[group].push({
                kind: crd.spec?.names?.kind,
                plural: crd.spec?.names?.plural,
                version: storageVersion,
                namespaced: crd.spec?.scope === 'Namespaced',
                group: group
            });
        }
        // Sort groups alphabetically, and resources within each group
        const sortedGroups: Record<string, any[]> = {};
        Object.keys(groups).sort().forEach((key: any) => {
            sortedGroups[key] = groups[key].sort((a: any, b: any) => a.kind.localeCompare(b.kind));
        });
        return sortedGroups;
    }, [crds]);

    const isMenuSearching = menuSearch.trim().length > 0;
    const customResourcesTitleMatches = matchesSidebarSearch(menuSearch, 'Custom Resources');
    const filteredCRDGroups = useMemo(
        () => filterCRDGroups(crdGroups, menuSearch, customResourcesTitleMatches),
        [crdGroups, menuSearch, customResourcesTitleMatches]
    );
    const showCRDDefinitions = matchesSidebarSearch(menuSearch, 'Custom Resources', 'Definitions', 'crds');

    const toggleCRDGroup = (groupName: string) => {
        setExpandedCRDGroups((prev: Record<string, boolean>) => ({
            ...prev,
            [groupName]: !prev[groupName]
        }));
    };

    // Compute effective sidebar layout from config or defaults
    const sidebarLayout = config?.ui?.sidebar?.layout;
    const excludedItems = config?.ui?.sidebar?.excludedItems;
    const menuGroups = useMemo(() => {
        if (!sidebarLayout) {
            const defaultSections = DEFAULT_MENU_SECTIONS.map((s: any) => ({ id: s.id, title: s.title, items: [...s.items] }));
            // Convert to renderable format with icon/label lookups
            return defaultSections
                .map((section: any) => ({
                    id: section.id,
                    title: section.title,
                    items: section.items
                        .filter((id: any) => ALL_MENU_ITEMS[id])
                        .map((id: any) => {
                            const def = ALL_MENU_ITEMS[id];
                            return { id: def.id, label: def.label, icon: def.icon };
                        }),
                }))
                .filter((group: any) => group.id === 'custom-resources' || group.items.length > 0);
        }

        const { sections, newExcluded } = reconcileLayout(sidebarLayout, excludedItems);
        if (newExcluded.length > 0) {
            // Persist newly discovered defaultHidden items
            setConfig('ui.sidebar.excludedItems', [...(excludedItems ?? []), ...newExcluded]);
        }

        // Convert to renderable format with icon/label lookups
        return sections
            .map((section: any) => ({
                id: section.id,
                title: section.title,
                items: section.items
                    .filter((id: any) => ALL_MENU_ITEMS[id])
                    .map((id: any) => {
                        const def = ALL_MENU_ITEMS[id];
                        return { id: def.id, label: section.itemLabels?.[id] || def.label, icon: def.icon };
                    }),
            }))
            .filter((group: any) => group.id === 'custom-resources' || group.items.length > 0);
    }, [sidebarLayout, excludedItems]);

    const filteredMenuGroups = useMemo(() => {
        const standardGroups = menuGroups.filter(group => group.id !== 'custom-resources');
        const matchingStandardGroups = filterSidebarGroups(standardGroups, menuSearch);
        const customResourcesGroup = menuGroups.find(group => group.id === 'custom-resources');
        const customResourcesMatches = showCRDDefinitions || Object.keys(filteredCRDGroups).length > 0;

        if (customResourcesGroup && customResourcesMatches) {
            const customIndex = menuGroups.findIndex(group => group.id === 'custom-resources');
            const beforeCustom = matchingStandardGroups.filter(group =>
                menuGroups.findIndex(candidate => candidate.id === group.id) < customIndex
            );
            const afterCustom = matchingStandardGroups.filter(group =>
                menuGroups.findIndex(candidate => candidate.id === group.id) > customIndex
            );
            return [...beforeCustom, customResourcesGroup, ...afterCustom];
        }

        return matchingStandardGroups;
    }, [menuGroups, menuSearch, showCRDDefinitions, filteredCRDGroups]);

    // Collapsed categories state with localStorage persistence
    // Custom Resources and Diagnostics are collapsed by default
    const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => {
        try {
            const saved = localStorage.getItem('kubikles_collapsed_groups');
            if (saved) {
                const parsed = JSON.parse(saved);
                // Ensure Custom Resources defaults to collapsed if not set
                if (parsed['Custom Resources'] === undefined) {
                    parsed['Custom Resources'] = true;
                }
                // Ensure Diagnostics defaults to collapsed if not set
                if (parsed['Diagnostics'] === undefined) {
                    parsed['Diagnostics'] = true;
                }
                return parsed;
            }
            return { 'Custom Resources': true, 'Diagnostics': true };
        } catch {
            return { 'Custom Resources': true, 'Diagnostics': true };
        }
    });

    useEffect(() => {
        localStorage.setItem('kubikles_collapsed_groups', JSON.stringify(collapsedGroups));
    }, [collapsedGroups]);

    useEffect(() => {
        if (isMenuSearching && currentContext) {
            ensureCRDsLoaded();
        }
    }, [isMenuSearching, currentContext, ensureCRDsLoaded]);

    const toggleGroup = (groupTitle: string) => {
        const isCurrentlyCollapsed = collapsedGroups[groupTitle];
        // If opening Custom Resources, trigger lazy load
        if (groupTitle === 'Custom Resources' && isCurrentlyCollapsed) {
            ensureCRDsLoaded();
        }
        setCollapsedGroups((prev: Record<string, boolean>) => ({
            ...prev,
            [groupTitle]: !prev[groupTitle]
        }));
    };

    const handleViewChange = (viewId: string) => {
        Logger.info("Navigating to view", { view: viewId });
        onViewChange(viewId);
    };

    const handleContextChange = (newContext: string) => {
        Logger.info("Context change requested from Sidebar", { context: newContext });
        onContextChange(newContext);
    };

    return (
        <div
            className="w-64 bg-surface border-r border-border flex flex-col h-full relative"
            style={contextColor ? { borderLeft: `4px solid ${contextColor}` } : undefined}
            data-context-color={contextColor ?? undefined}
        >
            {/* Header - pl-20 on macOS for traffic light buttons, pl-4 for server mode or non-macOS */}
            <div className={`h-14 shrink-0 flex items-center border-b border-border ${isServerMode ? 'pl-4' : `${isMac ? 'pl-20' : 'pl-4'} titlebar-drag`}`}>
                <div className="flex items-center gap-2 text-primary font-bold text-lg select-none">
                    <img src={appIcon} alt="" className="h-6 w-6 rounded-full" />
                    <span>Kubikles</span>
                </div>
            </div>

            {/* Context Selector */}
            <div className="p-4 border-b border-border shrink-0">
                <div className="flex items-center justify-between mb-2">
                    <label className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                        Context
                    </label>
                    <div className="flex items-center gap-1">
                        <LinkBoundary><OpenLinkButton /></LinkBoundary>
                        <button
                            onClick={() => setShowContextManager(true)}
                            className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-white transition-colors"
                            title="Manage contexts"
                        >
                            <WrenchScrewdriverIcon className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>
                <div {...contextLinkAttrs(currentContext)}>
                    <SearchSelect
                        options={contexts}
                        value={currentContext}
                        onChange={handleContextChange}
                        placeholder="Select Context..."
                        onOpen={onContextSelectorOpen}
                        preserveOrder
                        optionAttributes={contextOptionAttributes}
                        onModifierSelect={onContextAdd ?? null}
                        modifierHint="Open in a new context tab"
                    />
                </div>
            </div>

            {/* Debug Cluster Config (dev builds only, debug-cluster context only) */}
            {debugClusterEnabled && currentContext === 'debug-cluster' && (
                <DebugClusterPanel />
            )}

            {/* Navigation */}
            <nav className="flex-1 overflow-y-auto">
                <div className="sticky top-0 z-10 bg-surface px-3 py-3">
                    <div className="relative">
                        <MagnifyingGlassIcon className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
                        <input
                            autoComplete="off"
                            autoCorrect="off"
                            autoCapitalize="off"
                            spellCheck={false}
                            type="search"
                            value={menuSearch}
                            onChange={(event) => setMenuSearch(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key === 'Escape') {
                                    setMenuSearch('');
                                    event.currentTarget.blur();
                                }
                            }}
                            placeholder="Search menu..."
                            aria-label="Search menu"
                            className="w-full rounded-md border border-border bg-surface-light py-1.5 pl-8 pr-8 text-sm text-white placeholder-gray-500 transition-colors focus:border-primary focus:outline-none"
                        />
                        {menuSearch && (
                            <button
                                type="button"
                                onClick={() => setMenuSearch('')}
                                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-gray-500 transition-colors hover:bg-white/10 hover:text-white"
                                aria-label="Clear menu search"
                            >
                                <XMarkIcon className="h-3.5 w-3.5" />
                            </button>
                        )}
                    </div>
                </div>

                <div className="pb-4">
                    {filteredMenuGroups.map((group) => {
                    if (group.id === 'custom-resources') {
                        const isCollapsed = !isMenuSearching && collapsedGroups['Custom Resources'];
                        return (
                            <div key="custom-resources" className="mb-2">
                                <button
                                    onClick={() => toggleGroup('Custom Resources')}
                                    className="w-full px-4 py-1.5 flex items-center justify-between hover:bg-white/5 transition-colors"
                                >
                                    <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                                        Custom Resources
                                    </span>
                                    {isCollapsed ? (
                                        <ChevronRightIcon className="h-3.5 w-3.5 text-gray-400" />
                                    ) : (
                                        <ChevronDownIcon className="h-3.5 w-3.5 text-gray-400" />
                                    )}
                                </button>
                                {!isCollapsed && (
                                    <div className="px-2 mt-1">
                                        {showCRDDefinitions && (
                                            <button
                                                ref={activeView === 'crds' ? activeItemRef : undefined}
                                                onClick={() => handleViewChange('crds')}
                                                {...menuLinkAttrs('crds')}
                                                className={`w-full flex items-center gap-3 px-3 py-2 text-sm rounded-md transition-colors ${activeView === 'crds'
                                                    ? 'bg-primary/10 text-primary font-medium'
                                                    : 'text-gray-400 hover:text-text hover:bg-white/5'
                                                    }`}
                                            >
                                                <PuzzlePieceIcon className="h-5 w-5" />
                                                Definitions
                                            </button>
                                        )}
                                        {crdsLoading && (
                                            <div className="flex items-center gap-2 px-3 py-2 text-sm text-gray-400">
                                                <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary"></div>
                                                Loading...
                                            </div>
                                        )}
                                        {!crdsLoading && Object.keys(filteredCRDGroups).map((groupName) => {
                                            const isExpanded = expandedCRDGroups[groupName];
                                            const resources = filteredCRDGroups[groupName];
                                            return (
                                                <div key={groupName} className="mt-1">
                                                    <button
                                                        onClick={() => toggleCRDGroup(groupName)}
                                                        className="w-full flex items-center gap-2 px-3 py-1.5 text-xs rounded-md transition-colors text-gray-300 hover:text-white hover:bg-white/5"
                                                    >
                                                        {(isMenuSearching || isExpanded) ? (
                                                            <ChevronDownIcon className="h-3 w-3" />
                                                        ) : (
                                                            <ChevronRightIcon className="h-3 w-3" />
                                                        )}
                                                        <span className="truncate" title={groupName}>{groupName}</span>
                                                    </button>
                                                    {(isMenuSearching || isExpanded) && (
                                                        <ul className="ml-2 space-y-0.5">
                                                            {resources.map((res: any) => {
                                                                const viewId = `cr:${res.group}:${res.version}:${res.plural}:${res.kind}:${res.namespaced}`;
                                                                return (
                                                                    <li key={res.kind}>
                                                                        <button
                                                                            ref={activeView === viewId ? activeItemRef : undefined}
                                                                            onClick={() => handleViewChange(viewId)}
                                                                            {...menuLinkAttrs(viewId)}
                                                                            className={`w-full flex items-center pl-7 pr-2 py-1.5 text-sm rounded-md transition-colors ${activeView === viewId
                                                                                ? 'bg-primary/10 text-primary font-medium'
                                                                                : 'text-gray-400 hover:text-text hover:bg-white/5'
                                                                                }`}
                                                                        >
                                                                            {res.kind}
                                                                        </button>
                                                                    </li>
                                                                );
                                                            })}
                                                        </ul>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        );
                    }

                    const isCollapsed = !isMenuSearching && collapsedGroups[group.title];
                    return (
                        <div key={group.title} className="mb-2">
                            <button
                                onClick={() => toggleGroup(group.title)}
                                className="w-full px-4 py-1.5 flex items-center justify-between hover:bg-white/5 transition-colors"
                            >
                                <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                                    {group.title}
                                </span>
                                {isCollapsed ? (
                                    <ChevronRightIcon className="h-3.5 w-3.5 text-gray-400" />
                                ) : (
                                    <ChevronDownIcon className="h-3.5 w-3.5 text-gray-400" />
                                )}
                            </button>
                            {!isCollapsed && (
                                <ul className="space-y-1 px-2 mt-1">
                                    {group.items.map((item: any) => {
                                        const Icon = item.icon;
                                        return (
                                            <li key={item.id}>
                                                <button
                                                    ref={activeView === item.id ? activeItemRef : undefined}
                                                    onClick={() => handleViewChange(item.id)}
                                                    {...menuLinkAttrs(item.id)}
                                                    className={`w-full flex items-center gap-3 px-3 py-2 text-sm rounded-md transition-colors ${activeView === item.id
                                                        ? 'bg-primary/10 text-primary font-medium'
                                                        : 'text-gray-400 hover:text-text hover:bg-white/5'
                                                        }`}
                                                >
                                                    <Icon className="h-5 w-5" />
                                                    {item.label}
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </div>
                    );
                    })}
                    {filteredMenuGroups.length === 0 && (
                        <div className="px-4 py-8 text-center text-sm text-gray-500">
                            No menu items match “{menuSearch.trim()}”
                        </div>
                    )}
                </div>
            </nav>

            {/* Footer */}
            <div className="py-2 px-4 border-t border-border shrink-0">
                <div className="flex flex-wrap items-center gap-2 [&>button]:shrink-0">
                    <button
                        onClick={() => void copyVersion()}
                        className="p-1 rounded transition-colors text-gray-500 hover:text-white hover:bg-white/10"
                        title={fullVersion}
                        aria-label={`Copy version ${fullVersion}`}
                    >
                        <InformationCircleIcon className="w-4 h-4" />
                    </button>
                    <button
                        onClick={() => openConfigEditor()}
                        className="p-1 rounded transition-colors text-gray-500 hover:text-white hover:bg-white/10"
                        title="Settings"
                    >
                        <Cog6ToothIcon className="w-4 h-4" />
                    </button>
                    <button
                        onClick={openPerformancePanel}
                        className="p-1 rounded transition-colors text-gray-500 hover:text-white hover:bg-white/10"
                        title="Performance"
                    >
                        <ChartBarIcon className="w-4 h-4" />
                    </button>
                    {!isServerMode && (
                        <button
                            onClick={() => setShowLinkPhone(true)}
                            className="p-1 rounded transition-colors text-text hover:bg-surface-hover focus-visible:outline-primary"
                            aria-haspopup="dialog"
                            aria-label="Link phone"
                            title="Link phone"
                        >
                            <DevicePhoneMobileIcon className="w-4 h-4" />
                        </button>
                    )}
                    {config?.debug?.showDebugIcon && (
                        <button
                            onClick={toggleDebug}
                            className="p-1 rounded transition-colors text-gray-500 hover:text-white hover:bg-white/10"
                            title="Debug"
                        >
                            <BugAntIcon className="w-4 h-4" />
                        </button>
                    )}
                    {providerAvailable && (
                        <button
                            onClick={toggleAI}
                            className={`ml-auto p-1 rounded transition-colors ${
                                aiOpen
                                    ? 'text-purple-400 bg-purple-500/15'
                                    : 'text-gray-500 hover:text-purple-400 hover:bg-white/10'
                            }`}
                            title="AI Assistant"
                        >
                            <SparklesIcon className="w-4 h-4" />
                        </button>
                    )}
                </div>
            </div>

            {showContextManager && (
                <ContextManager
                    onClose={() => setShowContextManager(false)}
                    onContextsChanged={() => onContextSelectorOpen?.()}
                />
            )}
            {!isServerMode && <LinkPhoneDialog open={showLinkPhone} onClose={() => setShowLinkPhone(false)} />}
        </div>
    );
}

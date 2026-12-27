import React, { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import { Virtuoso } from 'react-virtuoso';
import { GetMultiPodLogs, ListPods } from 'wailsjs/go/app/App';
import { useK8s } from '~/context';
import SearchSelect from '~/components/shared/SearchSelect';
import Tooltip from '~/components/shared/Tooltip';
import { LogDisplayControls, LogFieldFilter } from '~/components/shared/log-viewer/LogDisplayControls';
import { LogGrid } from '~/components/shared/log-viewer/LogGrid';
import { LogInspector } from '~/components/shared/log-viewer/LogInspector';
import { LogRow } from '~/components/shared/log-viewer/LogRow';
import { matchesLog } from '~/components/shared/log-viewer/structuredLogs';
import { useLogDisplay } from '~/components/shared/log-viewer/useLogDisplay';
import { useLogSelection } from '~/components/shared/log-viewer/useLogSelection';
import {
    MagnifyingGlassIcon,
    ArrowPathIcon,
    XMarkIcon,
    DocumentTextIcon,
    ArrowDownTrayIcon,
    TagIcon,
    ChevronDoubleDownIcon,
    ChevronDoubleUpIcon
} from '@heroicons/react/24/outline';

const TAIL_OPTIONS = [
    { value: 50, label: '50' },
    { value: 100, label: '100' },
    { value: 500, label: '500' },
    { value: 1000, label: '1000' }
];

const SINCE_OPTIONS = [
    { value: 60, label: '1 min' },
    { value: 300, label: '5 min' },
    { value: 600, label: '10 min' },
    { value: 1800, label: '30 min' },
    { value: 3600, label: '1 hour' }
];

function formatTimestamp(timestamp: any) {
    const date = new Date(timestamp);
    return date.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        fractionalSecondDigits: 3,
        hour12: false
    } as any);
}

export default function MultiLogViewer({
    initialNamespace = '',
    initialPodNames = [],
    initialLabelSelector = {},
    onClose
}: { initialNamespace?: string; initialPodNames?: string[]; initialLabelSelector?: Record<string, string>; onClose?: any }) {
    const { currentNamespace, currentContext, namespaces } = useK8s();
    const virtuosoRef = useRef<any>(null);

    // Sanitize namespace - don't use '*' (All Namespaces marker)
    const effectiveCurrentNamespace = (currentNamespace && currentNamespace !== '*') ? currentNamespace : 'default';
    const effectiveInitialNamespace = (initialNamespace && initialNamespace !== '*') ? initialNamespace : '';

    // Form state - namespace is now an array for multi-select (use '*' for all namespaces)
    const [selectedNamespaces, setSelectedNamespaces] = useState(
        effectiveInitialNamespace ? [effectiveInitialNamespace] : [effectiveCurrentNamespace]
    );
    const [selectorMode, setSelectorMode] = useState(
        Object.keys(initialLabelSelector).length > 0 ? 'label' : 'pods'
    );
    const [selectedPods, setSelectedPods] = useState(initialPodNames);
    const [labelSelector, setLabelSelector] = useState(
        Object.entries(initialLabelSelector).map(([k, v]) => `${k}=${v}`).join(', ')
    );
    const [container, setContainer] = useState('');
    const [tailLines, setTailLines] = useState(100);
    const [sinceSeconds, setSinceSeconds] = useState(300);

    // Available pods for selection
    const [availablePods, setAvailablePods] = useState<any[]>([]);
    const [loadingPods, setLoadingPods] = useState(false);

    // Display state
    const [entries, setEntries] = useState<any[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [searchQuery, setSearchQuery] = useState('');
    const [showPodNames, setShowPodNames] = useState(true);
    const [filterPod, setFilterPod] = useState('');

    const region = useRef<HTMLDivElement>(null);
    const request = useRef(0);
    useEffect(() => {
        // A response started on the previous cluster must never populate this context.
        request.current++;
        setEntries([]);
        setFilterPod('');
        setError(null);
        setLoading(false);
    }, [currentContext]);

    // Compute effective namespace for API calls
    // '*' means all namespaces (fetch with empty string), otherwise use the selected namespace(s)
    const isAllNamespaces = selectedNamespaces.includes('*') || selectedNamespaces.length === 0;
    const effectiveNamespace = isAllNamespaces ? '' : selectedNamespaces[0];

    // Fetch available pods when namespace changes
    // Empty namespace = all namespaces (show namespace-prefixed pod names)
    useEffect(() => {
        setLoadingPods(true);
        setSelectedPods([]); // Clear selection when namespace changes
        const requestId = `multi-log-pods-${Date.now()}`;
        // Empty string fetches from all namespaces
        ListPods(requestId, effectiveNamespace)
            .then((pods: any) => {
                const podItems = (pods || []).map((p: any) => {
                    const name = p.metadata?.name;
                    const ns = p.metadata?.namespace;
                    // When showing all namespaces, prefix pod name with namespace
                    return isAllNamespaces ? `${ns}/${name}` : name;
                }).filter(Boolean).sort();
                setAvailablePods(podItems);
            })
            .catch((err: any) => {
                console.error('Failed to list pods:', err);
                setAvailablePods([]);
            })
            .finally(() => setLoadingPods(false));
    }, [effectiveNamespace, isAllNamespaces, currentContext]);

    // Auto-fetch logs if opened with initial parameters
    const autoFetchDone = useRef(false);
    useEffect(() => {
        if (autoFetchDone.current) return;

        // Only auto-fetch if we have initial parameters
        const hasInitialPods = initialPodNames && initialPodNames.length > 0;
        const hasInitialLabels = initialLabelSelector && Object.keys(initialLabelSelector).length > 0;

        if (hasInitialPods || hasInitialLabels) {
            // Small delay to let the component state settle, then trigger fetch
            const id = ++request.current;
            const timer = setTimeout(() => {
                if (id !== request.current) return;
                autoFetchDone.current = true;
                // Inline fetch logic to avoid circular dependency
                const doFetch = async () => {
                    setLoading(true);
                    setError(null);
                    try {
                        const labels = hasInitialLabels ? initialLabelSelector : {};
                        const pods = hasInitialPods ? initialPodNames : [];

                        const result = await GetMultiPodLogs(
                            effectiveNamespace,
                            labels,
                            pods,
                            '', // container
                            tailLines,
                            sinceSeconds
                        );
                        if (id === request.current) setEntries(result || []);
                    } catch (err: any) {
                        if (id !== request.current) return;
                        setError(err.message || 'Failed to fetch logs');
                        setEntries([]);
                    } finally {
                        if (id === request.current) setLoading(false);
                    }
                };
                doFetch();
            }, 200);
            return () => clearTimeout(timer);
        }
    }, []); // Empty deps - only run on mount

    // Parse label selector string to object
    const parseLabelSelector = useCallback((str: string) => {
        if (!str.trim()) return {};
        const result: Record<string, string> = {};
        str.split(',').forEach((pair: any) => {
            const [key, value] = pair.trim().split('=').map((s: any) => s.trim());
            if (key && value !== undefined) {
                result[key] = value;
            }
        });
        return result;
    }, []);

    // Fetch logs
    const fetchLogs = useCallback(async () => {
        const id = ++request.current;
        setLoading(true);
        setError(null);

        try {
            const labels = selectorMode === 'label' ? parseLabelSelector(labelSelector) : {};
            // Convert '*' (All Pods marker) to actual pod list
            let pods = selectorMode === 'pods' ? selectedPods : [];
            if (pods.includes('*')) {
                pods = availablePods;
            }

            if (selectorMode === 'label' && Object.keys(labels).length === 0) {
                setError('Please provide at least one label selector');
                setLoading(false);
                return;
            }
            if (selectorMode === 'pods' && pods.length === 0) {
                setError('Please select at least one pod');
                setLoading(false);
                return;
            }

            let result: any[] = [];

            // When in "All Namespaces" mode, pods are prefixed with namespace/podname
            // Group by namespace and make separate API calls
            if (isAllNamespaces && selectorMode === 'pods') {
                const podsByNamespace: Record<string, string[]> = {};
                for (const pod of pods) {
                    const slashIdx = pod.indexOf('/');
                    if (slashIdx > 0) {
                        const ns = pod.substring(0, slashIdx);
                        const name = pod.substring(slashIdx + 1);
                        if (!podsByNamespace[ns]) podsByNamespace[ns] = [];
                        podsByNamespace[ns].push(name);
                    }
                }

                // Fetch logs from each namespace in parallel
                const promises = Object.entries(podsByNamespace).map(([ns, podNames]: [string, any]) =>
                    GetMultiPodLogs(ns, {}, podNames, container, tailLines, sinceSeconds)
                        .catch((err: any) => {
                            console.error(`[MultiLogViewer] Failed to fetch logs from ${ns}:`, err);
                            return [];
                        })
                );
                const results = await Promise.all(promises);
                result = results.flat();
            } else {
                // Single namespace mode
                result = await GetMultiPodLogs(
                    effectiveNamespace,
                    labels,
                    pods,
                    container,
                    tailLines,
                    sinceSeconds
                );
            }

            if (id !== request.current) return;
            setEntries(result || []);

            // Auto-scroll to bottom
            if (virtuosoRef.current && result?.length > 0) {
                setTimeout(() => {
                    virtuosoRef.current?.scrollToIndex({
                        index: result.length - 1,
                        behavior: 'smooth'
                    });
                }, 100);
            }
        } catch (err: any) {
            if (id !== request.current) return;
            setError(err.message || 'Failed to fetch logs');
            setEntries([]);
        } finally {
            if (id === request.current) setLoading(false);
        }
    }, [effectiveNamespace, isAllNamespaces, selectorMode, labelSelector, selectedPods, container, tailLines, sinceSeconds, parseLabelSelector, availablePods]);

    // Get unique pods for filter dropdown
    const uniquePods = useMemo(() => {
        const pods = new Set<any>();
        entries.forEach((e: any) => pods.add(e.podName));
        return Array.from(pods).sort();
    }, [entries]);

    const sources = useMemo(() => ({ allPods: true, allContainers: true }), [currentContext]);
    const logs = useMemo(() => entries.map((e, index) => ({
        content: e.message || '', timestamp: e.timestamp, podName: e.podName,
        container: e.container, color: e.color, index,
    })), [entries]);
    const display = useLogDisplay({
        context: currentContext || '', sources, entries: logs, count: logs.length, firstId: 0,
        defaultWrap: true, defaultTime: true,
    });
    const { view, fieldFilter } = display;
    const regex = useMemo(() => searchQuery
        ? new RegExp(searchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null, [searchQuery]);
    const filteredEntries = useMemo(() => logs.filter(entry => {
        if (filterPod && entry.podName !== filterPod) return false;
        if (fieldFilter && view.read(entry).fields.get(fieldFilter.key) !== fieldFilter.value) return false;
        return !regex || matchesLog(entry, regex, view.read, searchQuery);
    }), [logs, filterPod, fieldFilter, regex, view.read, searchQuery]);
    const highlight = useLogSelection(region, view, {
        displayCount: filteredEntries.length,
        getRow: i => ({ entry: filteredEntries[i], originalIndex: filteredEntries[i]?.index }),
    }, filteredEntries);

    // Download logs
    const downloadLogs = useCallback(() => {
        const content = filteredEntries.map((e: any) => {
            const ts = new Date(e.timestamp).toISOString();
            return `${ts} [${e.podName}/${e.container}] ${e.content}`;
        }).join('\n');

        const blob = new Blob([content], { type: 'text/plain' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `multi-pod-logs-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.log`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }, [filteredEntries]);

    return (
        <div className="h-full flex flex-col bg-background text-text">
            {/* Header */}
            <div className="flex-shrink-0 border-b border-border p-4">
                <div className="flex items-center justify-between mb-4">
                    <h2 className="text-lg font-semibold flex items-center gap-2">
                        <DocumentTextIcon className="h-5 w-5 text-green-400" />
                        Multi-Pod Log Viewer
                    </h2>
                    {onClose && (
                        <button
                            onClick={onClose}
                            className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                        >
                            <XMarkIcon className="h-5 w-5" />
                        </button>
                    )}
                </div>

                {/* Selector Mode Toggle */}
                <div className="flex gap-2 mb-3">
                    <button
                        onClick={() => setSelectorMode('pods')}
                        className={`px-3 py-1.5 rounded text-sm flex items-center gap-1.5 transition-colors ${
                            selectorMode === 'pods'
                                ? 'bg-primary text-white'
                                : 'bg-surface text-gray-300 hover:bg-surface-light'
                        }`}
                    >
                        <DocumentTextIcon className="h-4 w-4" />
                        Select Pods
                    </button>
                    <button
                        onClick={() => setSelectorMode('label')}
                        className={`px-3 py-1.5 rounded text-sm flex items-center gap-1.5 transition-colors ${
                            selectorMode === 'label'
                                ? 'bg-primary text-white'
                                : 'bg-surface text-gray-300 hover:bg-surface-light'
                        }`}
                    >
                        <TagIcon className="h-4 w-4" />
                        Label Selector
                    </button>
                </div>

                {/* Input Form */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-3">
                    <div>
                        <label className="block text-xs text-gray-400 mb-1">Namespace</label>
                        <SearchSelect
                            options={namespaces}
                            value={selectedNamespaces}
                            onChange={setSelectedNamespaces}
                            placeholder="Select namespace..."
                            multiSelect={true}
                        />
                    </div>
                    {selectorMode === 'pods' ? (
                        <div className="md:col-span-2">
                            <label className="block text-xs text-gray-400 mb-1">
                                Pods {loadingPods && <span className="text-gray-500">(loading...)</span>}
                            </label>
                            <SearchSelect
                                options={availablePods}
                                value={selectedPods}
                                onChange={setSelectedPods}
                                placeholder="Select pods..."
                                multiSelect={true}
                                disabled={loadingPods}
                                multiSelectLabels={{
                                    all: 'All Pods',
                                    count: (n: number) => `${n} pods selected`
                                }}
                            />
                        </div>
                    ) : (
                        <div className="md:col-span-2">
                            <label className="block text-xs text-gray-400 mb-1">
                                Label Selector (e.g., app=nginx, tier=frontend)
                            </label>
                            <input
                                autoCorrect="off"
                                autoCapitalize="off"
                                spellCheck={false}
                                type="text"
                                value={labelSelector}
                                onChange={(e: any) => setLabelSelector(e.target.value)}
                                className="w-full px-3 py-2 bg-background border border-border rounded-md text-text placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-primary/50"
                                placeholder="app=nginx"
                                autoComplete="off"
                            />
                        </div>
                    )}
                </div>

                <div className="flex items-center gap-3 flex-wrap">
                    <div className="flex items-center gap-2">
                        <label className="text-xs text-gray-400">Container:</label>
                        <input
                            autoCorrect="off"
                            autoCapitalize="off"
                            spellCheck={false}
                            type="text"
                            value={container}
                            onChange={(e: any) => setContainer(e.target.value)}
                            className="w-24 px-2 py-1 bg-background border border-border rounded text-xs text-text placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-primary/50"
                            placeholder="all"
                            autoComplete="off"
                        />
                    </div>
                    <div className="flex items-center gap-2">
                        <label className="text-xs text-gray-400">Tail:</label>
                        <div className="w-20">
                            <SearchSelect
                                options={TAIL_OPTIONS}
                                value={tailLines}
                                onChange={setTailLines}
                                placeholder="Tail"
                                getOptionValue={(t: any) => t.value}
                                getOptionLabel={(t: any) => t.label}
                                preserveOrder={true}
                                searchable={false}
                            />
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        <label className="text-xs text-gray-400">Since:</label>
                        <div className="w-24">
                            <SearchSelect
                                options={SINCE_OPTIONS}
                                value={sinceSeconds}
                                onChange={setSinceSeconds}
                                placeholder="Since"
                                getOptionValue={(s: any) => s.value}
                                getOptionLabel={(s: any) => s.label}
                                preserveOrder={true}
                                searchable={false}
                            />
                        </div>
                    </div>
                    <button
                        onClick={fetchLogs}
                        disabled={loading}
                        className="px-4 py-1.5 bg-primary hover:bg-primary/80 disabled:opacity-50 disabled:cursor-not-allowed rounded text-sm font-medium text-white flex items-center gap-2 transition-colors"
                    >
                        {loading ? (
                            <ArrowPathIcon className="h-4 w-4 animate-spin" />
                        ) : (
                            <MagnifyingGlassIcon className="h-4 w-4" />
                        )}
                        Fetch Logs
                    </button>
                </div>
            </div>

            {/* Error Display */}
            {error && (
                <div className="flex-shrink-0 p-4 bg-red-900/20 border-b border-red-800/50 text-red-400 text-sm">
                    {error}
                </div>
            )}

            {/* Toolbar */}
            {entries.length > 0 && (
                <div className="flex-shrink-0 p-2 border-b border-border bg-surface flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3 max-w-full overflow-x-auto whitespace-nowrap">
                        <span className="text-xs text-gray-400">
                            {filteredEntries.length} / {entries.length} lines
                        </span>
                        <div className="flex items-center gap-2">
                            <span className="text-xs text-gray-400">Pods:</span>
                            {uniquePods.map((pod: any, idx: number) => (
                                <button
                                    key={pod}
                                    onClick={() => setFilterPod(filterPod === pod ? '' : pod)}
                                    className={`text-xs px-2 py-0.5 rounded transition-colors ${
                                        filterPod === pod
                                            ? 'bg-primary text-white'
                                            : 'bg-surface-light hover:bg-white/10 text-gray-300'
                                    }`}
                                    style={{
                                        borderLeft: `3px solid ${
                                            ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#06B6D4', '#84CC16', '#F97316', '#6366F1'][idx % 10]
                                        }`
                                    }}
                                >
                                    {pod}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <LogDisplayControls display={display} />
                        <div className="relative">
                            <MagnifyingGlassIcon className="h-3.5 w-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-gray-500" />
                            <input
                                autoCorrect="off"
                                autoCapitalize="off"
                                spellCheck={false}
                                type="text"
                                value={searchQuery}
                                onChange={(e: any) => setSearchQuery(e.target.value)}
                                placeholder="Filter..."
                                className="w-36 pl-7 pr-2 py-1 bg-surface border border-border rounded text-xs text-text focus:outline-none focus:border-primary"
                                autoComplete="off"
                            />
                        </div>
                        <label className="flex items-center gap-1 text-xs text-gray-400 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={view.showTime}
                                onChange={() => display.toggleColumn('@time')}
                                className="rounded bg-surface border-border"
                            />
                            Timestamps
                        </label>
                        <label className="flex items-center gap-1 text-xs text-gray-400 cursor-pointer">
                            <input type="checkbox" checked={view.wrap} onChange={display.toggleWrap} />
                            Wrap lines
                        </label>
                        {view.mode === 'raw' && <label className="flex items-center gap-1 text-xs text-gray-400 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={showPodNames}
                                onChange={(e: any) => setShowPodNames(e.target.checked)}
                                className="rounded bg-surface border-border"
                            />
                            Pod Names
                        </label>}
                        <Tooltip content="Scroll to top">
                            <button
                                onClick={() => virtuosoRef.current?.scrollToIndex({ index: 0 })}
                                className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                            >
                                <ChevronDoubleUpIcon className="h-4 w-4" />
                            </button>
                        </Tooltip>
                        <Tooltip content="Scroll to bottom">
                            <button
                                onClick={() => virtuosoRef.current?.scrollToIndex({ index: 'LAST', align: 'end' })}
                                className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                            >
                                <ChevronDoubleDownIcon className="h-4 w-4" />
                            </button>
                        </Tooltip>
                        <Tooltip content="Download logs">
                            <button
                                onClick={downloadLogs}
                                className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                            >
                                <ArrowDownTrayIcon className="h-4 w-4" />
                            </button>
                        </Tooltip>
                    </div>
                </div>
            )}

            {/* Log Content */}
            <LogFieldFilter display={display} />
            <div className="flex flex-col flex-1 min-h-0">
                <LogGrid display={display} list={virtuosoRef}>
                    <div ref={region} data-log-region data-selectable-region tabIndex={-1} className="flex-1 min-h-0 overflow-hidden bg-background font-mono text-xs">
                        {loading ? (
                            <div className="flex items-center justify-center h-32">
                                <ArrowPathIcon className="h-8 w-8 text-gray-500 animate-spin" />
                            </div>
                        ) : entries.length === 0 ? (
                            <div className="flex flex-col items-center justify-center h-32 text-gray-500">
                                <DocumentTextIcon className="h-12 w-12 mb-2 opacity-50" />
                                <p>Select pods and fetch logs to view them here</p>
                            </div>
                        ) : filteredEntries.length === 0 ? (
                            <div className="flex flex-col items-center justify-center h-32 text-gray-500">
                                <MagnifyingGlassIcon className="h-12 w-12 mb-2 opacity-50" />
                                <p>No logs match your filter</p>
                            </div>
                        ) : (
                            <Virtuoso
                                ref={virtuosoRef}
                                data={filteredEntries}
                                itemsRendered={highlight}
                                itemContent={(_, entry) => (
                                    <LogRow entry={entry} id={entry.index} view={view} inspect={display.inspect}
                                        selected={display.selected?.entry === entry} regex={regex}
                                        snapshotPrefix={view.mode === 'raw' && (
                                            <>
                                                {view.showTime && <span className="text-gray-500 mr-3 shrink-0">{formatTimestamp(entry.timestamp)}</span>}
                                                {showPodNames && <span className="mr-3 shrink-0 font-medium" style={{ color: entry.color }}>
                                                    [{entry.podName}/{entry.container}]
                                                </span>}
                                            </>
                                        )} />
                                )}
                                style={{ height: '100%' }}
                            />
                        )}
                    </div>
                </LogGrid>
                <LogInspector display={display} regex={regex} />
            </div>
        </div>
    );
}

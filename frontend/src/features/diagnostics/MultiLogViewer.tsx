import React, { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import './diagnostics.css';
import { PinObservation, type Observation, useEvidence } from '~/components/layout/Evidence';
import { useTabActive } from '~/components/shared/log-viewer/TabActiveContext';
import { type SourceLine, logQueries, mergeLogBatch, sourceLevel, sourceLevels, sourceName, sourcePod } from '~/components/shared/inspection/sourceLogs';
import { Virtuoso } from 'react-virtuoso';
import { GetMultiPodLogs, ListPods } from 'wailsjs/go/app/App';
import { useK8s } from '~/context';
import SearchSelect from '~/components/shared/SearchSelect';
import Tooltip from '~/components/shared/Tooltip';
import { stripAnsiCodes } from '~/components/shared/log-viewer/logUtils';
import { LogDisplayControls, LogFieldFilter } from '~/components/shared/log-viewer/LogDisplayControls';
import { LogGrid } from '~/components/shared/log-viewer/LogGrid';
import { LogInspector } from '~/components/shared/log-viewer/LogInspector';
import { LogRow } from '~/components/shared/log-viewer/LogRow';
import { matchesLog, type LogEntry } from '~/components/shared/log-viewer/structuredLogs';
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

const sourcePalette = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#06B6D4', '#84CC16', '#F97316', '#6366F1'];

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

function formatTimestamp(timestamp: number) {
    return new Date(timestamp).toISOString().slice(11, 23);
}

type MergedLine = SourceLine & LogEntry;

function observationFor(entry: MergedLine | undefined, context: string): Observation | null {
    if (!context || !entry?.timestamp || !Number.isFinite(Date.parse(entry.timestamp))) return null;
    return {
        context, namespace: entry.namespace, kind: 'Pod', name: entry.podName, container: entry.container,
        source: 'Multi-Pod Logs', at: Date.parse(entry.timestamp), text: entry.timestamp + ' ' + stripAnsiCodes(entry.content),
    };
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
    const [entries, setEntries] = useState<MergedLine[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [searchQuery, setSearchQuery] = useState('');
    const [showPodNames, setShowPodNames] = useState(true);
    const [filterPod, setFilterPod] = useState('');
    const [level, setLevel] = useState('');
    const { mark } = useEvidence();
    const region = useRef<HTMLDivElement>(null);
    const [podReadError, setPodReadError] = useState('');
    const [notices, setNotices] = useState<SourceLine[]>([]);
    const [following, setFollowing] = useState(false);
    const [fetched, setFetched] = useState(false);
    const [lastRead, setLastRead] = useState(0);
    const sequence = useRef(0);
    const active = useTabActive();
    const selector = selectorMode === 'label' ? labelSelector : null;
    const pods = selectedPods.includes('*') ? availablePods : selectedPods;
    const query = useMemo(() => ({ currentContext, selectedNamespaces, pods, selector, container, tailLines, sinceSeconds }),
        [currentContext, selectedNamespaces, pods, selector, container, tailLines, sinceSeconds]);
    const initial = useRef(query);
    const initialSelection = useRef(initialPodNames.length > 0 || Object.keys(initialLabelSelector).length > 0);

    useEffect(() => {
        let mounted = true;
        const all = selectedNamespaces.includes('*') || !selectedNamespaces.length;
        setLoadingPods(true);
        setAvailablePods([]);
        setPodReadError('');
        const requests = (all ? [''] : selectedNamespaces).map(async namespace => {
            try {
                const list = await ListPods(`multi-log-pods-${namespace}-${Date.now()}`, namespace);
                return (list || []).map((pod: any) => {
                    const { name, namespace: ns } = pod.metadata || {};
                    return name && (all || selectedNamespaces.length > 1 ? `${ns}/${name}` : name);
                }).filter(Boolean);
            } catch (error) {
                if (mounted) setPodReadError(previous => [previous, `${namespace || 'All namespaces'} · ${String(error)}`].filter(Boolean).join(' · '));
                return [];
            }
        });
        Promise.all(requests).then(lists => {
            if (!mounted) return;
            setAvailablePods(lists.flat().sort());
            setLoadingPods(false);
        });
        return () => { mounted = false; };
    }, [selectedNamespaces, currentContext]);

    const loadBatch = useCallback(async (append: boolean) => {
        const id = ++sequence.current;
        setLoading(true);
        setError(null);
        try {
            const groups = logQueries(query.selectedNamespaces, query.pods, query.selector);
            const batches = await Promise.all(groups.map(async ({ namespace, names, labels }): Promise<SourceLine[]> => {
                try {
                    const logs = await GetMultiPodLogs(namespace, labels, names, query.container, query.tailLines, query.sinceSeconds);
                    return (logs || []).map((row: SourceLine) => ({ ...row, namespace: row.namespace || namespace }));
                } catch (err) {
                    const message = String(err);
                    return [{ namespace: namespace || 'All namespaces', podName: '', container: '', message,
                        sourceState: /forbidden|unauthorized|denied/i.test(message) ? 'denied' : 'unavailable' }];
                }
            }));
            if (id !== sequence.current) return;
            const batch = batches.flat();
            setNotices(batch.filter(line => line.sourceState));
            const lines = batch.filter(line => !line.sourceState).map(line => ({ ...line, content: line.message || '' }));
            setEntries(previous => mergeLogBatch(append ? previous : [], lines, append ? 10000 : Infinity));
            setFetched(true);
            setLastRead(Date.now());
        } catch (err) {
            if (id !== sequence.current) return;
            setError(err instanceof Error ? err.message : String(err));
            setFollowing(false);
        } finally {
            if (id === sequence.current) setLoading(false);
        }
    }, [query]);

    useEffect(() => {
        setFollowing(false);
        setEntries([]);
        setNotices([]);
        setFilterPod('');
        setError(null);
        setFetched(false);
        setLoading(false);
        if (initial.current === query && initialSelection.current) void loadBatch(false);
        return () => { sequence.current++; };
    }, [query, loadBatch]);

    useEffect(() => {
        if (!following || !active) return;
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout>;
        const poll = async () => {
            await loadBatch(true);
            if (!cancelled) timer = setTimeout(poll, 3000);
        };
        void poll();
        return () => {
            cancelled = true;
            clearTimeout(timer);
            sequence.current++;
            setLoading(false);
        };
    }, [following, active, loadBatch]);

    // The filter and the gutter must agree even when the backend returns
    // sources in a different order from the sorted filter list.
    const podColors = useMemo(() => {
        const colors = new Map<string, string>();
        for (const line of entries) {
            const pod = sourcePod(line);
            if (!colors.has(pod)) colors.set(pod, line.color || sourcePalette[colors.size % sourcePalette.length]);
        }
        return new Map([...colors].sort(([a], [b]) => a.localeCompare(b)));
    }, [entries]);

    const sources = useMemo(() => ({
        allPods: true, allContainers: true,
        qualifyPods: query.selectedNamespaces.length !== 1 || query.selectedNamespaces[0] === '*',
    }), [query]);
    const display = useLogDisplay({
        context: currentContext || '', sources, entries, count: entries.length, firstId: 0,
        defaultWrap: true, defaultTime: true,
    });
    const { view, fieldFilter, selected } = display;
    const focused = observationFor(selected ? entries[selected.id] : undefined, currentContext);
    const selectTime = (entry: LogEntry, id: number) => {
        const observation = observationFor(entries[id], currentContext);
        if (!observation) return;
        setFollowing(false);
        if (selected?.entry !== entry) display.inspect(entry, id);
        mark({ ...observation, text: 'Log timestamp' });
    };
    const regex = useMemo(() => searchQuery
        ? new RegExp(searchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null, [searchQuery]);
    // Row ids always refer to the unfiltered batch, even across duplicate timestamps.
    const filteredEntries = useMemo(() => {
        const result: { entry: MergedLine; originalIndex: number }[] = [];
        entries.forEach((entry, originalIndex) => {
            if (filterPod && sourcePod(entry) !== filterPod) return;
            if (level && sourceLevel(stripAnsiCodes(entry.content), view.read(entry).fields.get('@level')) !== level) return;
            if (fieldFilter && view.read(entry).fields.get(fieldFilter.key) !== fieldFilter.value) return;
            if (regex && !matchesLog(entry, regex, view.read, searchQuery)) return;
            result.push({ entry, originalIndex });
        });
        return result;
    }, [entries, filterPod, level, fieldFilter, regex, view.read, searchQuery]);
    const highlight = useLogSelection(region, view, {
        displayCount: filteredEntries.length,
        getRow: i => filteredEntries[i],
    }, filteredEntries);

    // Download logs
    const downloadLogs = useCallback(() => {
        const content = filteredEntries.map(({ entry: e }) => {
            const ts = e.timestamp && Number.isFinite(Date.parse(e.timestamp)) ? new Date(e.timestamp).toISOString() : 'No timestamp';
            return `${ts} [${sourceName(e)}] ${e.message}`;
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
        <div className="diagnostic-workspace">
            {/* Header */}
            <div className="border-b border-border px-4 pb-2">
                <div className="workspace-page-head !px-0 !border-none">
                    <h1>
                        <DocumentTextIcon className="h-5 w-5 text-green-400" />
                        Multi-Pod Log Viewer
                    </h1><span className="text-xs text-gray-400">{currentContext}</span>
                    {onClose && (
                        <button
                            aria-label="Close Multi-Pod Logs"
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
                        aria-pressed={selectorMode === 'pods'}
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
                        aria-pressed={selectorMode === 'label'}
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
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-2">
                    <div>
                        <label className="block text-xs text-gray-400 mb-1">Namespace</label>
                        <SearchSelect
                            options={namespaces}
                            value={selectedNamespaces}
                            onChange={(value: string[]) => { setSelectedNamespaces(value); setSelectedPods([]); }}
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
                        onClick={() => loadBatch(false)}
                        disabled={loading || following}
                        className="px-4 py-1.5 bg-primary hover:bg-primary/80 disabled:opacity-50 disabled:cursor-not-allowed rounded text-sm font-medium text-white flex items-center gap-2 transition-colors"
                    >
                        {loading ? (
                            <ArrowPathIcon className="h-4 w-4 animate-spin" />
                        ) : (
                            <MagnifyingGlassIcon className="h-4 w-4" />
                        )}
                        Fetch Logs
                    </button>
                    <button className="workspace-control" aria-pressed={following} disabled={loading && !following}
                        onClick={() => setFollowing(value => !value)}>
                        {following ? 'Pause all' : 'Follow · 3s'}
                    </button>
                    {fetched && <span className="text-xs text-gray-400">
                        {following ? 'Polling every 3s · Latest 10,000 lines' : 'Snapshot'} · {formatTimestamp(lastRead)} UTC
                    </span>}
                </div>
            </div>

            {/* Error Display */}
            {error && (
                <div className="flex-shrink-0 p-4 bg-red-900/20 border-b border-red-800/50 text-red-400 text-sm">
                    {error}
                </div>
            )}

            {((selectorMode === 'pods' && podReadError) || notices.length > 0) && <div className="diagnostic-notices" role="status">
                {selectorMode === 'pods' && podReadError && <p>Pod selection incomplete · {podReadError}</p>}
                {notices.map((item, index) => <div className="flex items-baseline gap-2" key={index}>
                    <span className="log-source font-mono break-all">{sourceName(item)}</span><b>{item.sourceState}</b> {item.message}
                </div>)}
            </div>}

            {/* Toolbar */}
            {entries.length > 0 && (
                <div className="diagnostic-tools bg-surface justify-between">
                    <div className="flex flex-wrap items-center gap-3 min-w-0">
                        <span className="text-xs text-gray-400">
                            {filteredEntries.length} / {entries.length} lines
                        </span>
                        <div className="flex max-w-full overflow-x-auto items-center gap-2">
                            <span className="text-xs text-gray-400">Pods</span>
                            {Array.from(podColors, ([pod, color]) => (
                                <button
                                    key={pod}
                                    aria-pressed={filterPod === pod}
                                    onClick={() => setFilterPod(filterPod === pod ? '' : pod)}
                                    className={`text-xs px-2 py-0.5 rounded transition-colors ${
                                        filterPod === pod
                                            ? 'bg-primary text-white'
                                            : 'bg-surface-light hover:bg-white/10 text-gray-300'
                                    }`}
                                    style={{ borderLeft: `3px solid ${color}` }}
                                >
                                    {pod}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                        <LogDisplayControls display={display} />
                        <select className="workspace-control" aria-label="Log level" value={level} onChange={event => setLevel(event.target.value)}
                            title="Levels come from a line prefix or reported field. Other formats are Unspecified.">
                            <option value="">All levels</option>
                            {sourceLevels.map(name => <option key={name}>{name}</option>)}
                        </select>
                        <div className="relative">
                            <MagnifyingGlassIcon className="h-3.5 w-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-gray-500" />
                            <input
                                autoCorrect="off"
                                autoCapitalize="off"
                                spellCheck={false}
                                type="text"
                                aria-label="Filter merged logs"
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
                                aria-label="Scroll to top" disabled={!filteredEntries.length}
                                onClick={() => virtuosoRef.current?.scrollToIndex({ index: 0 })}
                                className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                            >
                                <ChevronDoubleUpIcon className="h-4 w-4" />
                            </button>
                        </Tooltip>
                        <Tooltip content="Scroll to bottom">
                            <button
                                aria-label="Scroll to bottom" disabled={!filteredEntries.length}
                                onClick={() => virtuosoRef.current?.scrollToIndex({ index: 'LAST', align: 'end' })}
                                className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                            >
                                <ChevronDoubleDownIcon className="h-4 w-4" />
                            </button>
                        </Tooltip>
                        <Tooltip content="Download logs">
                            <button
                                aria-label="Download logs" disabled={!filteredEntries.length}
                                onClick={downloadLogs}
                                className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                            >
                                <ArrowDownTrayIcon className="h-4 w-4" />
                            </button>
                        </Tooltip>
                    </div>
                </div>
            )}

            {focused && focused.context === currentContext && <div className="diagnostic-tools bg-surface">
                <b className="break-all">{[focused.namespace, focused.name, focused.container].filter(Boolean).join('/')}</b>
                <span className="font-mono truncate flex-1 min-w-24" title={focused.text}>{focused.text}</span>
                <PinObservation value={focused} label="Pin line" />
                <button className="inspection-link" onClick={display.close}>Dismiss</button>
            </div>}

            <LogFieldFilter display={display} />
            <div className="diagnostic-content flex flex-col bg-background">
                <LogGrid display={display} list={virtuosoRef}>
                    <div ref={region} data-log-region data-selectable-region tabIndex={-1} className="flex-1 min-h-0 overflow-hidden font-mono text-xs">
                        {loading && !fetched ? (
                            <div className="flex items-center justify-center h-32">
                                <ArrowPathIcon className="h-8 w-8 text-gray-500 animate-spin" />
                            </div>
                        ) : entries.length === 0 ? (
                            <div className="flex flex-col items-center justify-center h-32 text-gray-500">
                                <DocumentTextIcon className="h-12 w-12 mb-2 opacity-50" />
                                <p>{fetched ? 'No log lines from the available sources' : 'Select pods and fetch logs to view them here'}</p>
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
                                initialTopMostItemIndex={filteredEntries.length - 1}
                                followOutput={following && !selected}
                                itemsRendered={highlight}
                                itemContent={(_, { entry, originalIndex }) => {
                                    const at = Date.parse(entry.timestamp || '');
                                    const marked = selected?.entry === entry;
                                    return (
                                        <LogRow entry={entry} id={originalIndex} view={view} inspect={display.inspect}
                                            selected={marked} regex={regex} onTime={selectTime}
                                            snapshotPrefix={view.mode === 'raw' && <>
                                                {view.showTime && <button type="button" className="inspection-link mr-3 shrink-0"
                                                    disabled={!Number.isFinite(at)}
                                                    title={`Mark log time · ${entry.timestamp || 'No timestamp'}`}
                                                    aria-label={`Mark log time for ${sourceName(entry)} · ${entry.timestamp || 'No timestamp'}`}
                                                    aria-pressed={marked} onClick={() => selectTime(entry, originalIndex)}>
                                                    {Number.isFinite(at) ? formatTimestamp(at) : 'No timestamp'}
                                                </button>}
                                                {showPodNames && <span className="log-source" title={sourceName(entry)}>
                                                    <i style={{ background: podColors.get(sourcePod(entry)) }} />
                                                    <span>{sourceName(entry)}</span>
                                                </span>}
                                            </>} />
                                    );
                                }}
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

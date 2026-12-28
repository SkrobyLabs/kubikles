import React, { useState, useCallback, useMemo, useEffect } from 'react';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import {
    GetFlowTimeline,
    ListDeployments,
    ListStatefulSets,
    ListDaemonSets,
    ListPods,
    ListServices,
    ListIngresses,
    ListJobs,
    ListCronJobs
} from 'wailsjs/go/app/App';
import { usePluginPermission } from '~/plugins/PluginHost';
import { useK8s } from '~/context';
import { useEvidence, utcTime } from '~/components/layout/Evidence';
import type { k8s } from 'wailsjs/go/models';
import './diagnostics.css';
import SearchSelect from '~/components/shared/SearchSelect';
import { converter, normalizeAnsiCodes } from '~/components/shared/log-viewer/logUtils';
import {
    MagnifyingGlassIcon,
    ClockIcon,
    ExclamationTriangleIcon,
    ExclamationCircleIcon,
    InformationCircleIcon,
    DocumentTextIcon,
    BellAlertIcon,
    ArrowPathIcon,
    XMarkIcon
} from '@heroicons/react/24/outline';

const RESOURCE_TYPES = [
    { value: 'deployment', label: 'Deployment' },
    { value: 'statefulset', label: 'StatefulSet' },
    { value: 'daemonset', label: 'DaemonSet' },
    { value: 'pod', label: 'Pod' },
    { value: 'service', label: 'Service' },
    { value: 'ingress', label: 'Ingress' },
    { value: 'job', label: 'Job' },
    { value: 'cronjob', label: 'CronJob' }
];

// Helper to fetch resources - handles different function signatures
// Backend has inconsistent signatures: some need (requestId, ns), some just (ns), some (requestId, ctx, ns)
const fetchResourcesByType = async (type: string, namespace: string) => {
    const requestId = `flow-timeline-${type}-${Date.now()}`;
    switch (type) {
        case 'deployment':
            return ListDeployments(requestId, namespace);
        case 'statefulset':
            return ListStatefulSets(requestId, namespace);
        case 'daemonset':
            return ListDaemonSets(requestId, namespace);
        case 'pod':
            return ListPods(requestId, namespace);
        case 'service':
            return ListServices(requestId, namespace);
        case 'ingress':
            return ListIngresses(requestId, namespace);
        case 'job':
            return ListJobs(requestId, namespace);
        case 'cronjob':
            return ListCronJobs(requestId, namespace);
        default:
            return [];
    }
};

const DURATION_OPTIONS = [
    { value: 5, label: '5 min' },
    { value: 10, label: '10 min' },
    { value: 30, label: '30 min' },
    { value: 60, label: '1 hour' },
    { value: 180, label: '3 hours' }
];

const SEVERITY_OPTIONS = [
    { value: 'all', label: 'All Severity' },
    { value: 'error', label: 'Errors' },
    { value: 'warning', label: 'Warnings' },
    { value: 'info', label: 'Info' }
];

const TYPE_OPTIONS = [
    { value: 'all', label: 'All Types' },
    { value: 'event', label: 'Events' },
    { value: 'log', label: 'Logs' },
    { value: 'restart', label: 'Restarts' }
];

const SEVERITY_ICONS = {
    error: ExclamationCircleIcon,
    warning: ExclamationTriangleIcon,
    info: InformationCircleIcon
};

const ENTRY_TYPE_ICONS = {
    event: BellAlertIcon,
    log: DocumentTextIcon,
    change: ArrowPathIcon
};

const lanes = [['event', 'Events'], ['restart', 'Restarts'], ['log', 'Error logs'], ['change', 'Changes']] as const;
type TimelineRow = k8s.FlowTimelineEntry;
const clock = (time: number) => new Date(time).toLocaleTimeString([], { hour12: false });

function TimeBands({ rows, end, minutes, logs, jump }: {
    rows: TimelineRow[]; end: number; minutes: number; logs: boolean; jump: (index: number) => void;
}) {
    const { currentContext } = useK8s();
    const { reference } = useEvidence();
    const start = end - minutes * 60_000;
    const step = (end - start) / 24;
    const ref = reference?.context === currentContext ? reference?.at : undefined;
    return <>
        <div className="flex justify-between text-xs text-gray-400 ml-28"><span>{clock(start)}</span><span>{clock(end)}</span></div>
        {lanes.map(([key, label]) => {
            const indices = rows.flatMap((item, i) => item.entryType === key ? [i] : []);
            if ((key === 'log' && !logs) || (key === 'change' && !indices.length)) return null;
            const bins = Array.from({ length: 24 }, () => [] as number[]);
            for (const index of indices) {
                const t = Date.parse(rows[index].timestamp);
                if (Number.isFinite(t)) bins[Math.min(23, Math.max(0, Math.floor((t - start) / step)))].push(index);
            }
            return <div key={key} className="timeline-lane">
                <label>{label} · {indices.length}</label>
                {bins.map((bin, i) => {
                    const from = start + i * step;
                    const hint = `${label} · ${bin.length} · ${clock(from)} – ${clock(from + step)}`;
                    return bin.length === 0 ? <span key={i} title={hint} /> :
                        <button key={i} title={hint} aria-label={hint}
                            aria-pressed={ref !== undefined && ref >= from && ref < from + step}
                            onClick={() => jump(bin[0])}>{bin.length}</button>;
                })}
            </div>;
        })}
    </>;
}

function TimelineEntry({ entry, expanded, onToggle, onMark }: {
    entry: TimelineRow; expanded: boolean; onToggle: () => void; onMark: () => void;
}) {
    const { currentContext } = useK8s();
    const { reference } = useEvidence();
    const SeverityIcon = SEVERITY_ICONS[entry.severity as keyof typeof SEVERITY_ICONS] || InformationCircleIcon;
    const TypeIcon = ENTRY_TYPE_ICONS[entry.entryType as keyof typeof ENTRY_TYPE_ICONS] || ArrowPathIcon;
    const at = Date.parse(entry.timestamp);
    const marked = reference?.context === currentContext && reference?.at === at;
    return <article className="timeline-entry px-4 py-2" aria-current={marked}>
        <div className="flex items-center flex-wrap gap-2 text-xs">
            <SeverityIcon aria-label={entry.severity} className={`h-4 w-4 ${entry.severity === 'error' ? 'inspection-danger' : entry.severity === 'warning' ? 'inspection-warning' : 'text-gray-400'}`}/>
            <button className="inspection-link font-mono" title={Number.isFinite(at) ? utcTime(at) : undefined} disabled={!Number.isFinite(at)}
                aria-label="Mark observation time" onClick={onMark}>{Number.isFinite(at) ? clock(at) : 'No timestamp'}</button>
            <b className="break-all">{[entry.namespace, entry.resourceRef, entry.container].filter(Boolean).join(' / ')}</b>
            <TypeIcon className="h-3.5 w-3.5 text-gray-400" /><span className="capitalize">{entry.entryType}</span>
            {entry.details && <button className="inspection-link ml-auto" aria-expanded={expanded} onClick={onToggle}>{expanded ? 'Hide details' : 'Details'}</button>}
        </div>
        <div className="timeline-message mt-1 text-sm" dangerouslySetInnerHTML={{ __html: converter.toHtml(normalizeAnsiCodes(entry.message || '')) }} />
        {expanded && entry.details && <div className="timeline-message bg-background p-2 mt-2 font-mono text-xs"
            dangerouslySetInnerHTML={{ __html: converter.toHtml(normalizeAnsiCodes(entry.details)) }} />}
    </article>;
}

export default function FlowTimeline({
    resourceType = '',
    namespace = '',
    name = '',
    onClose
}: { resourceType?: string; namespace?: string; name?: string; onClose?: any }) {
    const { currentNamespace, currentContext, namespaces } = useK8s();
    // Don't use '*' (All Namespaces) as a namespace - fall back to 'default'
    const effectiveNamespace = (currentNamespace && currentNamespace !== '*') ? currentNamespace : 'default';
    const [formData, setFormData] = useState({
        resourceType: resourceType || 'deployment',
        namespace: namespace || effectiveNamespace,
        name: name || ''
    });
    const [durationMinutes, setDurationMinutes] = useState(10);
    const canReadLogs = usePluginPermission('flow-timeline', 'timeline.logs');
    const [wantLogs, setIncludeLogs] = useState(true);
    const includeLogs = canReadLogs && wantLogs;
    const [results, setEntries] = useState<TimelineRow[]>([]);
    const { mark } = useEvidence();
    const list = React.useRef<VirtuosoHandle>(null);
    const ticket = React.useRef(0);
    const [readError, setReadError] = useState('');
    const [captured, setCaptured] = useState<{ at: number; logs: boolean } | null>(null);
    // Revocation also hides logs already displayed or still in flight.
    const readable = useMemo(() => canReadLogs ? results : results.filter(e => e.entryType !== 'log' && e.source !== 'Logs'), [results, canReadLogs]);
    const entries = useMemo(() => readable.filter(e => e.entryType !== 'gap'), [readable]);
    const gaps = readable.filter(e => e.entryType === 'gap');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [expandedEntries, setExpandedEntries] = useState(new Set<any>());
    const [severityFilter, setSeverityFilter] = useState('all');
    const [typeFilter, setTypeFilter] = useState('all');
    const [searchQuery, setSearchQuery] = useState('');

    // Available resources for the selected type and namespace
    const [availableResources, setAvailableResources] = useState<any[]>([]);
    const [loadingResources, setLoadingResources] = useState(false);

    useEffect(() => {
        ticket.current++;
        setLoading(false);
        setEntries([]);
        setError(null);
        setCaptured(null);
    }, [currentContext, formData, durationMinutes]);

    useEffect(() => {
        if (!canReadLogs) {
            ticket.current++;
            setLoading(false);
            setEntries(previous => previous.filter(e => e.entryType !== 'log' && e.source !== 'Logs'));
            setCaptured(prev => prev && { ...prev, logs: false });
            setTypeFilter(prev => prev === 'log' ? 'all' : prev);
        }
    }, [canReadLogs]);

    // Fetch available resources when type or namespace changes
    useEffect(() => {
        if (!formData.resourceType || !formData.namespace) {
            setAvailableResources([]);
            return;
        }

        let active = true;
        setReadError('');
        setAvailableResources([]);
        const fetchResources = async () => {
            setLoadingResources(true);
            try {
                const resources = await fetchResourcesByType(formData.resourceType, formData.namespace);
                const resourceNames = (resources || [])
                    .map((r: any) => r.metadata?.name)
                    .filter(Boolean)
                    .sort();
                if (active) setAvailableResources(resourceNames);
            } catch (err: any) {
                if (!active) return;
                setReadError(String(err?.message || err));
                setAvailableResources([]);
            } finally {
                if (active) setLoadingResources(false);
            }
        };

        fetchResources();
        return () => { active = false; };
    }, [formData.resourceType, formData.namespace, currentContext]);

    // Filter namespaces to exclude empty (All Namespaces) option
    const namespaceOptions = useMemo(() =>
        (namespaces || []).filter((ns: any) => ns !== ''),
    [namespaces]);

    const fetchTimeline = useCallback(async () => {
        if (!formData.resourceType || !formData.name) {
            setError('Resource type and name are required');
            return;
        }

        const id = ++ticket.current;
        setLoading(true);
        setCaptured(null);
        setEntries([]);
        setExpandedEntries(new Set());
        setError(null);

        try {
            const result = await GetFlowTimeline(
                formData.resourceType,
                formData.namespace,
                formData.name,
                durationMinutes,
                includeLogs
            );
            if (ticket.current !== id) return;
            setCaptured({ at: Date.now(), logs: includeLogs });
            setEntries(result || []);
        } catch (err: any) {
            if (ticket.current !== id) return;
            setError(String(err?.message || err || 'Failed to fetch timeline'));
            setEntries([]);
        } finally {
            if (ticket.current === id) setLoading(false);
        }
    }, [formData, durationMinutes, includeLogs]);

    const toggleEntry = useCallback((index: TimelineRow) => {
        setExpandedEntries(prev => {
            const next = new Set(prev);
            if (next.has(index)) {
                next.delete(index);
            } else {
                next.add(index);
            }
            return next;
        });
    }, []);

    const filteredEntries = useMemo(() => {
        return entries.filter((entry: any) => {
            if (severityFilter !== 'all' && entry.severity !== severityFilter) return false;
            if (typeFilter !== 'all' && entry.entryType !== typeFilter) return false;
            if (searchQuery) {
                const query = searchQuery.toLowerCase();
                const matchesMessage = entry.message?.toLowerCase().includes(query);
                const matchesResource = [entry.resourceRef, entry.namespace, entry.container].some(v => v?.toLowerCase().includes(query));
                const matchesDetails = entry.details?.toLowerCase().includes(query);
                if (!matchesMessage && !matchesResource && !matchesDetails) return false;
            }
            return true;
        });
    }, [entries, severityFilter, typeFilter, searchQuery]);

    function markTime(index: number) {
        const row = filteredEntries[index];
        if (!row || !currentContext || !Number.isFinite(Date.parse(row.timestamp))) return;
        mark({ context: currentContext, namespace: row.namespace || formData.namespace,
            kind: row.kind || formData.resourceType, name: row.name || formData.name, container: row.container,
            source: 'Flow Timeline', at: Date.parse(row.timestamp), text: row.entryType });
        list.current?.scrollToIndex({ index, align: 'center' });
    }

    const stats = useMemo(() => {
        const counts: Record<string, number> = { error: 0, warning: 0, info: 0, event: 0, log: 0 };
        entries.forEach((e: any) => {
            counts[e.severity] = (counts[e.severity] || 0) + 1;
            counts[e.entryType] = (counts[e.entryType] || 0) + 1;
        });
        return counts;
    }, [entries]);

    return (
        <div className="diagnostic-workspace">
            {/* Header */}
            <div className="border-b border-border bg-surface px-4 pb-2">
                <div className="workspace-page-head !px-0 !border-none">
                    <h1>
                        <ClockIcon className="h-5 w-5 text-blue-400" />
                        Flow Timeline
                    </h1>
                    {onClose && (
                        <button
                            onClick={onClose}
                            className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                        >
                            <XMarkIcon className="h-5 w-5" />
                        </button>
                    )}
                </div>

                {/* Input Form */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-2">
                    <div>
                        <label className="block text-xs text-gray-400 mb-1">Resource Type</label>
                        <SearchSelect
                            options={RESOURCE_TYPES}
                            value={formData.resourceType}
                            onChange={(val: any) => setFormData(prev => ({ ...prev, resourceType: val, name: '' }))}
                            placeholder="Select type..."
                            getOptionValue={(rt: any) => rt.value}
                            getOptionLabel={(rt: any) => rt.label}
                            preserveOrder={true}
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-gray-400 mb-1">Namespace</label>
                        <SearchSelect
                            options={namespaceOptions}
                            value={formData.namespace}
                            onChange={(val: any) => setFormData(prev => ({ ...prev, namespace: val, name: '' }))}
                            placeholder="Select namespace..."
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-gray-400 mb-1">
                            Resource Name {loadingResources && <span className="text-gray-500">(loading...)</span>}
                        </label>
                        <SearchSelect
                            options={availableResources}
                            value={formData.name}
                            onChange={(val: any) => setFormData(prev => ({ ...prev, name: val }))}
                            placeholder={loadingResources ? "Loading..." : "Select resource..."}
                            disabled={loadingResources}
                        />
                    </div>
                    <div className="flex items-end gap-2">
                        <button
                            onClick={fetchTimeline}
                            disabled={loading || !formData.name}
                            className="flex-1 px-4 py-[9px] bg-primary hover:bg-primary/80 disabled:opacity-50 disabled:cursor-not-allowed rounded text-sm font-medium text-white flex items-center justify-center gap-2 transition-colors"
                        >
                            {loading ? (
                                <ArrowPathIcon className="h-4 w-4 animate-spin" />
                            ) : (
                                <MagnifyingGlassIcon className="h-4 w-4" />
                            )}
                            Analyze
                        </button>
                    </div>
                </div>

                {/* Options */}
                <div className="flex items-center gap-4 flex-wrap text-xs">
                    <div className="flex items-center gap-2">
                        <label className="text-gray-400">Duration:</label>
                        <div className="w-24">
                            <SearchSelect
                                options={DURATION_OPTIONS}
                                value={durationMinutes}
                                onChange={setDurationMinutes}
                                placeholder="Duration"
                                getOptionValue={(d: any) => d.value}
                                getOptionLabel={(d: any) => d.label}
                                preserveOrder={true}
                                searchable={false}
                            />
                        </div>
                    </div>
                    <label className="flex items-center gap-2" title={canReadLogs ? undefined : 'Allow pod error logs in Settings → Plugins'}>
                        <input
                            type="checkbox"
                            disabled={!canReadLogs}
                            checked={includeLogs}
                            onChange={(e: any) => setIncludeLogs(e.target.checked)}
                            className="rounded bg-surface border-border"
                        />
                        <span className="text-gray-300">Include error logs</span>
                    </label>
                </div>
            </div>

            {/* Error Display */}
            {error && (
                <div className="flex-shrink-0 p-4 bg-red-900/20 border-b border-red-800/50 text-red-400 text-sm">
                    {error}
                </div>
            )}

            {readError && <div className="diagnostic-notices" role="status">Resource list unavailable · {readError}</div>}
            {captured && <section className="timeline-band">
                <header>
                    <b>{currentContext} / {formData.namespace} / {formData.resourceType} / {formData.name}</b>
                    <span className="text-gray-400">Latest {Math.min(200, entries.length)} of up to 200 entries · {captured.logs && canReadLogs ? 'Last 500 lines per app container' : canReadLogs ? 'Logs excluded' : 'Log access disabled'}</span>
                </header>
                <TimeBands end={captured.at} minutes={durationMinutes} rows={filteredEntries} logs={captured.logs && canReadLogs} jump={markTime} />
            </section>}
            {gaps.length > 0 && <div role="status" className="diagnostic-notices">
                {gaps.map((row, index) => <div key={index}><b>{row.message}</b> · {[row.namespace, row.resourceRef, row.container].filter(Boolean).join(' / ')}</div>)}
            </div>}

            {/* Stats & Filters */}
            {entries.length > 0 && (
                <div className="py-2 px-4 border-b border-border bg-surface">
                    <div className="flex items-center justify-between gap-4 flex-wrap">
                        <div className="flex items-center gap-4 text-xs">
                            <span className="text-gray-400">{entries.length} entries</span>
                            <div className="flex items-center gap-2">
                                <span className="flex items-center gap-1 text-red-400">
                                    <ExclamationCircleIcon className="h-3.5 w-3.5" />
                                    {stats.error}
                                </span>
                                <span className="flex items-center gap-1 text-amber-400">
                                    <ExclamationTriangleIcon className="h-3.5 w-3.5" />
                                    {stats.warning}
                                </span>
                                <span className="flex items-center gap-1 text-blue-400">
                                    <InformationCircleIcon className="h-3.5 w-3.5" />
                                    {stats.info}
                                </span>
                            </div>
                        </div>

                        <div className="flex items-center gap-3 flex-wrap">
                            <div className="relative">
                                <MagnifyingGlassIcon className="pointer-events-none h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
                                <input
                                    autoCorrect="off"
                                    autoCapitalize="off"
                                    spellCheck={false}
                                    type="text"
                                    value={searchQuery}
                                    onChange={(e: any) => setSearchQuery(e.target.value)}
                                    placeholder="Search..."
                                    className="w-48 pl-9 pr-3 py-2 bg-surface border border-border rounded text-sm text-text focus:outline-none focus:border-primary"
                                    autoComplete="off"
                                />
                            </div>
                            <div className="w-32">
                                <SearchSelect
                                    options={SEVERITY_OPTIONS}
                                    value={severityFilter}
                                    onChange={setSeverityFilter}
                                    placeholder="Severity"
                                    getOptionValue={(s: any) => s.value}
                                    getOptionLabel={(s: any) => s.label}
                                    preserveOrder={true}
                                    searchable={false}
                                />
                            </div>
                            <div className="w-28">
                                <SearchSelect
                                    options={TYPE_OPTIONS}
                                    value={typeFilter}
                                    onChange={setTypeFilter}
                                    placeholder="Type"
                                    getOptionValue={(t: any) => t.value}
                                    getOptionLabel={(t: any) => t.label}
                                    preserveOrder={true}
                                    searchable={false}
                                />
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Timeline Content */}
            <div className="diagnostic-content">
                {loading ? (
                    <div className="flex items-center justify-center h-32">
                        <ArrowPathIcon className="h-8 w-8 text-gray-500 animate-spin" />
                    </div>
                ) : entries.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-32 text-gray-500">
                        <ClockIcon className="h-12 w-12 mb-2 opacity-50" />
                        <p>{captured ? 'No dated entries from available sources in this window' : 'Enter a resource to analyze its timeline'}</p>
                    </div>
                ) : filteredEntries.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-32 text-gray-500">
                        <MagnifyingGlassIcon className="h-12 w-12 mb-2 opacity-50" />
                        <p>No entries match your filters</p>
                    </div>
                ) : (
                    <Virtuoso
                        ref={list}
                        data={filteredEntries}
                        itemContent={(index, entry) => (
                            <TimelineEntry
                                entry={entry}
                                expanded={expandedEntries.has(entry)}
                                onMark={() => markTime(index)}
                                onToggle={() => toggleEntry(entry)}
                            />
                        )}
                    />
                )}
            </div>
        </div>
    );
}

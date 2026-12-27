import { MetricSourceContext } from '~/components/shared/metrics/MetricSourceContext';
import React, { useState, useEffect, useMemo } from 'react';
import {
    ChartBarIcon,
    ServerIcon,
    CubeIcon,
    ArrowRightIcon,
    ExclamationTriangleIcon,
    ArrowPathIcon,
} from '@heroicons/react/24/outline';
import AggregateResourceBar from '~/components/shared/AggregateResourceBar';
import { useClusterMetrics } from '~/hooks/useClusterMetrics';
import { useK8s, useUI } from '~/context';
import { usePodMetrics } from '~/hooks/usePodMetrics';
import NodeMetricsTab from '~/components/shared/NodeMetricsTab';
import PodMetricsTab from '~/components/shared/PodMetricsTab';
import { readNamed } from '~/components/shared/inspection/readNamed';
import { Bar, useRelated } from '~/components/shared/inspection/related';
import '~/components/shared/inspection/details.css';
import './MetricsList.css';
import { formatBytes, formatCpu } from '~/utils/formatting';

// Tooltip text for over-committed resources
const OVERCOMMIT_TOOLTIP = "Over-committed: Some containers are using more CPU/memory than their requests. This works because other pods aren't using their full reservations. Under contention, pods would be throttled to their guaranteed amounts.";

// Percentage display with tooltip for over-committed values (>100%)
const PercentValue = ({ value, className = "" }: any) => {
    const isOverCommitted = value > 100;
    return (
        <span
            className={`${className} ${isOverCommitted ? 'cursor-help' : ''}`}
            title={isOverCommitted ? OVERCOMMIT_TOOLTIP : undefined}
        >
            {value}%{isOverCommitted && <span className="text-yellow-500 ml-0.5">*</span>}
        </span>
    );
};

// Metric row in the summary table
const MetricRow = ({ label, usage, reserved, committed, capacity, formatFn, usagePercent, reservedPercent, committedPercent }: any) => (
    <tr className="border-b border-border/50 last:border-0">
        <td className="py-2 text-sm font-medium text-text">{label}</td>
        <td className="py-2 text-sm text-right text-blue-400">{formatFn(usage)}</td>
        <td className="py-2 text-sm text-right text-yellow-400">{reserved != null ? formatFn(reserved) : '-'}</td>
        <td className="py-2 text-sm text-right text-red-400">{committed != null ? formatFn(committed) : '-'}</td>
        <td className="py-2 text-sm text-right text-gray-400">{formatFn(capacity)}</td>
        <td className="py-2 pl-4 w-48">
            <AggregateResourceBar
                usagePercent={usagePercent}
                reservedPercent={reservedPercent}
                committedPercent={committedPercent}
                showPercent={false}
                barClassName="w-full h-4"
            />
        </td>
    </tr>
);

// Cluster summary card with comprehensive stats
const ClusterSummaryCard = ({ clusterTotals, loading }: any) => {
    return (
        <div className="bg-surface border border-border rounded-lg p-4">
            <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wider mb-2">
                Cluster Summary
            </h2>
            {loading ? (
                <div className="flex items-center gap-2 text-gray-400">
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary"></div>
                    Loading metrics...
                </div>
            ) : (
                <>
                    <div className="metric-totals">
                        <span><ServerIcon /> Nodes reporting <b>{clusterTotals.nodeCount}</b></span>
                        <span><CubeIcon /> Pods <b>{clusterTotals.podCount} / {clusterTotals.podCapacity} · {clusterTotals.podPercent}%</b></span>
                        <span>CPU committed <b><PercentValue value={clusterTotals.cpuCommittedPercent} /></b></span>
                        <span>Memory committed <b><PercentValue value={clusterTotals.memCommittedPercent} /></b></span>
                    </div>
                    {/* Detailed breakdown table */}
                    <div className="overflow-x-auto">
                        <table className="w-full min-w-[540px]">
                            <thead>
                                <tr className="text-xs text-gray-500 uppercase tracking-wider">
                                    <th className="text-left pb-2 font-medium">Resource</th>
                                    <th className="text-right pb-2 font-medium text-blue-400">Usage</th>
                                    <th className="text-right pb-2 font-medium text-yellow-400">Reserved</th>
                                    <th className="text-right pb-2 font-medium text-red-400">Committed</th>
                                    <th className="text-right pb-2 font-medium">Capacity</th>
                                    <th className="text-left pb-2 pl-4 font-medium">Distribution</th>
                                </tr>
                            </thead>
                            <tbody>
                                <MetricRow
                                    label="CPU"
                                    usage={clusterTotals.cpuUsage}
                                    reserved={clusterTotals.cpuReserved}
                                    committed={clusterTotals.cpuCommitted}
                                    capacity={clusterTotals.cpuCapacity}
                                    formatFn={formatCpu}
                                    usagePercent={clusterTotals.cpuUsagePercent}
                                    reservedPercent={clusterTotals.cpuReservedPercent}
                                    committedPercent={clusterTotals.cpuCommittedPercent}
                                />
                                <MetricRow
                                    label="Memory"
                                    usage={clusterTotals.memUsage}
                                    reserved={clusterTotals.memReserved}
                                    committed={clusterTotals.memCommitted}
                                    capacity={clusterTotals.memCapacity}
                                    formatFn={formatBytes}
                                    usagePercent={clusterTotals.memUsagePercent}
                                    reservedPercent={clusterTotals.memReservedPercent}
                                    committedPercent={clusterTotals.memCommittedPercent}
                                />
                                <MetricRow
                                    label="Pods"
                                    usage={clusterTotals.podCount}
                                    capacity={clusterTotals.podCapacity}
                                    formatFn={(v: any) => v}
                                    usagePercent={clusterTotals.podPercent}
                                />
                            </tbody>
                        </table>
                    </div>

                    {/* Legend */}
                    <div className="flex items-center gap-6 mt-4 text-xs text-gray-500">
                        <span className="flex items-center gap-1.5">
                            <span className="w-3 h-3 bg-primary rounded"></span>
                            Usage (actual)
                        </span>
                        <span className="flex items-center gap-1.5">
                            <span className="w-3 h-3 bg-yellow-500 rounded"></span>
                            Reserved excess
                        </span>
                        <span className="flex items-center gap-1.5">
                            <span className="w-3 h-3 bg-red-500 rounded"></span>
                            Committed
                        </span>
                    </div>
                </>
            )}
        </div>
    );
};

// Column definitions for nodes table
const nodeColumns = [
    { key: 'name', label: 'Node', align: 'left', getValue: (n: any) => n.name },
    { key: 'cpuPercent', label: 'CPU Used', align: 'right', color: 'text-blue-400', getValue: (n: any) => n.cpuPercent },
    { key: 'cpuReservedPercent', label: 'CPU Rsv', align: 'right', color: 'text-yellow-400', getValue: (n: any) => n.cpuReservedPercent },
    { key: 'cpuCommittedPercent', label: 'CPU Comm', align: 'right', color: 'text-red-400', getValue: (n: any) => n.cpuCommittedPercent },
    { key: 'memPercent', label: 'Mem Used', align: 'right', color: 'text-blue-400', getValue: (n: any) => n.memPercent },
    { key: 'memReservedPercent', label: 'Mem Rsv', align: 'right', color: 'text-yellow-400', getValue: (n: any) => n.memReservedPercent },
    { key: 'memCommittedPercent', label: 'Mem Comm', align: 'right', color: 'text-red-400', getValue: (n: any) => n.memCommittedPercent },
    { key: 'podPercent', label: 'Pods', align: 'right', color: 'text-gray-300', getValue: (n: any) => n.podPercent },
];

// Nodes table
const NodesTable = ({ nodes, onNodeClick, onViewAll }: any) => {
    const [sortConfig, setSortConfig] = useState({ key: 'cpuCommittedPercent', direction: 'desc' });

    const handleSort = (key: any) => {
        setSortConfig(prev => ({
            key,
            direction: prev.key === key && prev.direction === 'desc' ? 'asc' : 'desc'
        }));
    };

    const sortedNodes = useMemo(() => {
        const column = nodeColumns.find((c: any) => c.key === sortConfig.key);
        if (!column) return nodes;

        return [...nodes].sort((a, b) => {
            const aVal = column.getValue(a);
            const bVal = column.getValue(b);

            // String comparison for name
            if (sortConfig.key === 'name') {
                const cmp = String(aVal).localeCompare(String(bVal));
                return sortConfig.direction === 'asc' ? cmp : -cmp;
            }

            // Numeric comparison for percentages
            if (aVal < bVal) return sortConfig.direction === 'asc' ? -1 : 1;
            if (aVal > bVal) return sortConfig.direction === 'asc' ? 1 : -1;
            return 0;
        });
    }, [nodes, sortConfig]);

    return (
        <div className="bg-surface border border-border rounded-lg p-4">
            <div className="flex items-center justify-between mb-4">
                <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wider flex items-center gap-2">
                    <ServerIcon className="h-4 w-4" />
                    Nodes
                </h2>
                <button
                    onClick={onViewAll}
                    className="flex items-center gap-1 text-xs text-primary hover:text-primary/80 transition-colors"
                >
                    View All
                    <ArrowRightIcon className="h-3 w-3" />
                </button>
            </div>

            {nodes.length === 0 ? (
                <div className="text-sm text-gray-500">No node metrics available</div>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead>
                            <tr className="text-xs text-gray-500 uppercase tracking-wider">
                                {nodeColumns.map((col: any) => (
                                    <th
                                        key={col.key}
                                        className={`pb-2 font-medium cursor-pointer hover:text-gray-300 transition-colors ${col.align === 'right' ? 'text-right' : 'text-left'}`}
                                        aria-sort={sortConfig.key !== col.key ? 'none' : sortConfig.direction === 'desc' ? 'descending' : 'ascending'}
                                    >
                                        <button onClick={() => handleSort(col.key)} className={`flex w-full items-center gap-1 ${col.align === 'right' ? 'justify-end' : ''}`}>
                                            {col.label}
                                            {sortConfig.key === col.key && (
                                                <span className="text-primary">
                                                    {sortConfig.direction === 'asc' ? '↑' : '↓'}
                                                </span>
                                            )}
                                        </button>
                                    </th>
                                ))}
                                <th className="w-6"></th>
                            </tr>
                        </thead>
                        <tbody>
                            {sortedNodes.map((node: any) => (
                                <tr
                                    key={node.name}
                                    onClick={() => onNodeClick(node.name)}
                                    className="border-t border-border/50 hover:bg-white/5 cursor-pointer transition-colors"
                                >
                                    {nodeColumns.map((col: any) => {
                                        const value = col.getValue(node);
                                        const isCommitted = col.key === 'cpuCommittedPercent' || col.key === 'memCommittedPercent';
                                        return (
                                            <td
                                                key={col.key}
                                                className={`py-2 ${col.align === 'right' ? 'text-right' : ''} ${col.color || 'text-text'} ${col.key === 'name' ? 'truncate max-w-[180px]' : ''}`}
                                            >
                                                {col.key === 'name' ? <button className="inspection-link">{node.name}</button> : (
                                                    isCommitted ? <PercentValue value={value} /> : `${value}%`
                                                )}
                                            </td>
                                        );
                                    })}
                                    <td className="py-2">
                                        <ArrowRightIcon className="h-3 w-3 text-gray-500" />
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
};


function TimeSince({ time }: { time: number }) {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 10000);
        return () => clearInterval(timer);
    }, []);
    const seconds = Math.floor((now - time) / 1000);
    const stamp = new Date(time);
    return <time dateTime={stamp.toISOString()} title={stamp.toLocaleString()}>
        {seconds < -60 ? 'ahead of this clock' : seconds < 10 ? 'just now' : seconds < 60 ? `${seconds}s ago` :
            seconds < 3600 ? `${Math.floor(seconds / 60)}m ago` : stamp.toLocaleString()}
    </time>;
}

type Subject = { name: string; namespace?: string };
type RankedReading = Subject & { cpuUsage: number; memoryUsage: number; cpuCapacity: number; memCapacity: number };

function History({ subject, context }: { subject: Subject; context: string }) {
    const { currentContext } = useK8s();
    const { navigateWithSearch } = useUI();
    const { name, namespace } = subject;
    const stale = context !== currentContext;
    const details = useRelated(`pod/${namespace}/${name}`, !!namespace && !stale,
        () => readNamed({ kind: 'Pod', namespace, name }));
    return <div className="object-details flex h-full flex-col bg-background">
        <div className="object-heading pb-3">
            <div className="object-heading-content">
                <h2 className="object-title">{name}
                    <span className="object-subtitle"><span>{namespace ? 'Pod' : 'Node'} history</span>{namespace} · {context}</span>
                </h2>
                <button disabled={stale} className="inspection-link"
                    onClick={() => navigateWithSearch(namespace ? 'pods' : 'nodes', `name:"${name}"${namespace ? ` namespace:"${namespace}"` : ''}`)}>
                    View in {namespace ? 'Pods' : 'Nodes'} →
                </button>
            </div>
        </div>
        {details.error && <p className="inspection-message px-4">Pod specification unavailable. Showing reported series without resource limits.</p>}
        {namespace ? <PodMetricsTab pod={details.value ?? { metadata: { name, namespace } }} isStale={stale} /> :
            <NodeMetricsTab nodeName={name} isStale={stale} />}
    </div>;
}

export default function MetricsOverview({ isVisible }: { isVisible: boolean }) {
    const { navigateWithSearch, setActiveView, openTab } = useUI();
    const { currentContext } = useK8s();
    const [scope, setScope] = useState<'Nodes' | 'Pods' | 'Allocation'>('Nodes');
    const [rank, setRank] = useState<'cpuUsage' | 'memoryUsage'>('cpuUsage');
    const [query, setQuery] = useState('');
    const [limit, setLimit] = useState(40);
    const nodes = useClusterMetrics(isVisible);
    const pods = usePodMetrics(isVisible && scope === 'Pods', true, false);
    const current = scope === 'Pods' ? pods : nodes;
    const ranked = useMemo(() => {
        const entries: RankedReading[] = scope === 'Pods' ? Object.entries(pods.metrics).map(([id, row]) => {
            const [namespace, name] = id.split('/');
            return { ...row, namespace, name, cpuCapacity: row.nodeCpuCapacity, memCapacity: row.nodeMemCapacity };
        }) : nodes.nodeMetrics;
        const term = query.trim().toLowerCase();
        return entries.filter(row => !term || `${row.namespace || ''}/${row.name}`.toLowerCase().includes(term))
            .sort((a, b) => b[rank] - a[rank] || a.name.localeCompare(b.name));
    }, [scope, pods.metrics, nodes.nodeMetrics, rank, query]);
    const count = scope === 'Pods' ? Object.keys(pods.metrics).length : nodes.nodeMetrics.length;
    const showHistory = ({ name, namespace }: Subject) => {
        openTab({
            id: `metric-history-${currentContext}-${namespace || ''}/${name}`,
            context: currentContext, title: name + ' · History',
            resourceMeta: { name, namespace, kind: namespace ? 'Pod' : 'Node' },
            content: <History subject={{ name, namespace }} context={currentContext} />,
        });
    };
    return <MetricSourceContext.Provider value={current.sourceLabel}>
        <div className="flex min-h-0 h-full flex-col bg-background">
            <header className="workspace-page-head titlebar-drag">
                <h1>Metrics overview</h1>
                <button onClick={() => setActiveView('metrics-settings')}>Metrics settings</button>
                <button onClick={() => { void nodes.refresh(); if (scope === 'Pods') void pods.refresh(); }}
                    disabled={current.loading} title="Refresh metrics" aria-label="Refresh metrics">
                    <ArrowPathIcon className={`h-4 w-4 ${current.loading ? 'animate-spin' : ''}`} />
                </button>
            </header>
            <div className="min-h-0 flex-1 overflow-auto p-4">
                <div className="mx-auto max-w-screen-xl space-y-3">
                    {nodes.available && nodes.nodeMetrics.length > 0 && <MetricSourceContext.Provider value={nodes.sourceLabel}>
                        <ClusterSummaryCard clusterTotals={nodes.clusterTotals} loading={nodes.loading} />
                        <p className="inspection-message">
                            Totals cover {nodes.nodeMetrics.length}{nodes.listed ? ` of ${nodes.listed}` : ''} nodes · {nodes.sourceLabel || nodes.source}
                            {nodes.listed && nodes.nodeMetrics.length < nodes.listed ? ' · Nodes without readings excluded' : ''}
                        </p>
                    </MetricSourceContext.Provider>}
                    <section className="inspection-card" aria-label="Live consumption">
                        <div className="inspection-line">
                            <h2 className="font-semibold mr-auto">Live consumption</h2>
                            <div role="group" aria-label="Consumer type" className="workspace-segment">
                                {(['Nodes', 'Pods', 'Allocation'] as const).map(key => <button key={key}
                                    aria-pressed={scope === key} onClick={() => { setScope(key); setLimit(40); setQuery(''); }}>{key}</button>)}
                            </div>
                            {scope !== 'Allocation' && <input className="workspace-filter" type="search" aria-label="Filter consumers"
                                placeholder={scope === 'Pods' ? 'Namespace or pod…' : 'Filter nodes…'} value={query}
                                onChange={e => { setQuery(e.target.value); setLimit(40); }} />}
                        </div>
                        {current.available === null && <p role="status">Checking metrics availability…</p>}
                        {current.available === false && <div className="flex items-start gap-3">
                            <ExclamationTriangleIcon className="h-5 w-5 text-yellow-400" />
                            <div><h3>Live metrics unavailable</h3>
                                <p role="status" className="inspection-message">{current.error || 'Check access to the Metrics API or select a verified source.'}</p>
                                <button className="inspection-link" onClick={() => setActiveView('metrics-settings')}>Review sources</button>
                            </div>
                        </div>}
                        {current.available && <>
                            <p className="inspection-message">
                                {current.sourceLabel || current.source} · {count}{current.listed ? ` of ${current.listed} listed` : ''} {scope === 'Pods' ? 'pods' : 'nodes'} reporting
                                {current.receivedAt && <> · Fetched <TimeSince time={current.receivedAt} /></>}
                                {current.oldestSampleAt ? <> · Oldest sample <TimeSince time={current.oldestSampleAt} /></> : ' · Sample age unknown'}
                            </p>
                            {scope === 'Allocation' ? <NodesTable nodes={nodes.nodeMetrics}
                                onNodeClick={(name: string) => navigateWithSearch('nodes', `name:"${name}"`)}
                                onViewAll={() => setActiveView('nodes')} /> :
                                <div className="inspection-table metric-ranking">
                                    <table aria-label="Ranked consumption">
                                        <thead><tr><th>{scope === 'Pods' ? 'Namespace / Pod' : 'Node'}</th>
                                            {(['cpuUsage', 'memoryUsage'] as const).map(field => <th key={field} aria-sort={rank === field ? 'descending' : 'none'}>
                                                <button onClick={() => setRank(field)}>{field === 'cpuUsage' ? 'CPU' : 'Memory'}
                                                    <span aria-hidden="true">{rank === field ? ' ↓' : ' ↕'}</span></button>
                                            </th>)}
                                            <th>Inspect</th></tr></thead>
                                        <tbody>{ranked.slice(0, limit).map(row => <tr key={`${row.namespace}/${row.name}`}>
                                            <td><button className="inspection-link" onClick={() => showHistory(row)}>
                                                {row.namespace && <span className="text-gray-400">{row.namespace} / </span>}{row.name}
                                            </button></td>
                                            <td><Bar value={row.cpuUsage} max={row.cpuCapacity} label="Share of node CPU" />{formatCpu(row.cpuUsage)}</td>
                                            <td><Bar value={row.memoryUsage} max={row.memCapacity} label="Share of node memory" />{formatBytes(row.memoryUsage)}</td>
                                            <td><button className="inspection-link" onClick={() => showHistory(row)}>History →</button></td>
                                        </tr>)}</tbody>
                                    </table>
                                    {!ranked.length && <p className="inspection-message">{count ? 'No matching readings.' : 'No paired CPU and memory readings.'}</p>}
                                    {ranked.length > limit && <button className="inspection-link mt-2" onClick={() => setLimit(n => n + 40)}>More · {limit} of {ranked.length}</button>}
                                    {ranked.length > 0 && <p className="inspection-message">Bars show share of node allocatable capacity. Open History to inspect and pin a sample.</p>}
                                </div>}
                        </>}
                    </section>
                </div>
            </div>
        </div>
    </MetricSourceContext.Provider>;
}

import { NetworkChart } from './metrics/SupplementalCharts';
import MetricPair from './metrics/MetricPair';
import { sumObserved } from './metrics/aligned';
import { MetricSourceContext } from '~/components/shared/metrics/MetricSourceContext';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { ExclamationTriangleIcon, ChevronDownIcon } from '@heroicons/react/24/outline';
import { ArrowUturnLeftIcon } from '@heroicons/react/24/outline';
import { GetMetricsEventMarkers } from 'wailsjs/go/app/App';
import { useMetricHistory } from '~/hooks/useMetricHistory';
import { MetricSourceState } from './metrics/MetricSourceState';
import { formatBytes, formatCpu } from '~/utils/formatting';
import { getPodResourceRequests, parseCpuQuantity, parseMemoryQuantity } from '~/utils/resourceQuantities';
import { MetricsChart, type EventMarker } from './metrics/MetricsChart';

const parseOptionalCPU = (value: any) => value ? parseCpuQuantity(String(value)) : null;
const parseOptionalMemory = (value: any) => value ? parseMemoryQuantity(String(value)) : null;

const DURATIONS = [
    { value: '1h', label: '1h' },
    { value: '6h', label: '6h' },
    { value: '24h', label: '24h' },
    { value: '7d', label: '7d' },
    { value: '30d', label: '30d' },
    { value: 'all', label: 'All' },
];

export default function PodMetricsTab({ pod, isStale }: { pod: any; isStale: boolean }) {
    const [duration, setDuration] = useState('1h');
    const [selectedContainer, setSelectedContainer] = useState('all');
    const [dropdownOpen, setDropdownOpen] = useState(false);
    const [eventMarkers, setEventMarkers] = useState<EventMarker[]>([]);
    const [zoomRange, setZoomRange] = useState<{ startMs: number; endMs: number } | null>(null);

    const namespace = pod.metadata?.namespace;
    const podName = pod.metadata?.name;

    // Get container names and resources
    const containers = useMemo(() => {
        const initContainers = (pod.spec?.initContainers || []).map((c: any) => ({
            name: c.name,
            isInit: true,
            isSidecarInit: c.restartPolicy === 'Always',
            resources: c.resources || {}
        }));
        const regularContainers = (pod.spec?.containers || []).map((c: any) => ({
            name: c.name,
            isInit: false,
            isSidecarInit: false,
            resources: c.resources || {}
        }));
        return [...initContainers, ...regularContainers];
    }, [pod]);

    const podReservation = useMemo(() => getPodResourceRequests(pod), [pod]);

    // Get resources for a specific container
    const getContainerResources = useCallback((containerName: string) => {
        const container = containers.find((c: any) => c.name === containerName);
        if (!container) return { cpuRequest: null, cpuLimit: null, memRequest: null, memLimit: null };

        return {
            cpuRequest: parseOptionalCPU(container.resources?.requests?.cpu),
            cpuLimit: parseOptionalCPU(container.resources?.limits?.cpu),
            memRequest: parseOptionalMemory(container.resources?.requests?.memory),
            memLimit: parseOptionalMemory(container.resources?.limits?.memory),
        };
    }, [containers]);

    const { source, detecting, historyError, loading, error, data: metricsData } =
        useMetricHistory('pod', { namespace, name: podName, container: selectedContainer }, duration, zoomRange, isStale);

    const totals = useMemo(() => {
        const series = metricsData?.containers;
        if (!series || selectedContainer !== 'all' || series.length < 2) return null;
        const cpu = sumObserved(series.map((c: any) => c.cpu));
        const memory = sumObserved(series.map((c: any) => c.memory));
        const incomplete = [...cpu, ...memory].some(p => p.contributors !== series.length);
        const regular = pod.spec?.containers ?? [];
        const sidecars = (pod.spec?.initContainers ?? []).filter((c: any) => c.restartPolicy === 'Always');
        const active = [...regular, ...sidecars];
        function totalLimit(resource: 'cpu' | 'memory') {
            const parse = resource === 'cpu' ? parseOptionalCPU : parseOptionalMemory;
            const podLimit = parse(pod.spec?.resources?.limits?.[resource]);
            if (podLimit != null) return podLimit;
            const values = active.map(c => parse(c.resources?.limits?.[resource]));
            return values.length && values.every(v => v != null) ? values.reduce<number>((sum, v) => sum + (v ?? 0), 0) : null;
        }
        return { cpu, memory, incomplete, cpuLimit: totalLimit('cpu'), memoryLimit: totalLimit('memory') };
    }, [pod, metricsData, selectedContainer]);

    // Fetch event markers (pod-level, shared across CPU/Memory charts)
    useEffect(() => {
        if (!namespace || !podName || isStale) return;
        let active = true;
        setEventMarkers([]);
        GetMetricsEventMarkers(namespace, podName, 'pod', duration)
            .then((m: EventMarker[]) => { if (active) setEventMarkers(m || []); })
            .catch(() => {});
        return () => { active = false; };
    }, [namespace, podName, duration, isStale]);

    const handleZoomSelect = useCallback((startMs: number, endMs: number) => {
        setZoomRange({ startMs, endMs });
    }, []);

    const handleDurationChange = useCallback((d: string) => {
        setDuration(d);
        setZoomRange(null);
    }, []);

    const effectiveDuration = useMemo(() => {
        if (!zoomRange) return duration;
        const rangeHours = (zoomRange.endMs - zoomRange.startMs) / 3_600_000;
        if (rangeHours <= 1) return '1h';
        if (rangeHours <= 6) return '6h';
        if (rangeHours <= 24) return '24h';
        if (rangeHours <= 168) return '7d';
        return '30d';
    }, [zoomRange, duration]);

    const filteredMarkers = useMemo(() => {
        if (!zoomRange) return eventMarkers;
        return eventMarkers.filter(m => m.timestamp >= zoomRange.startMs && m.timestamp <= zoomRange.endMs);
    }, [eventMarkers, zoomRange]);

    // Format CPU (millicores)
    const formatCPU = (value: number) => {
        if (value < 1) return `${(value * 1000).toFixed(0)}µ`;
        if (value < 1000) return `${value.toFixed(1)}m`;
        return `${(value / 1000).toFixed(2)} cores`;
    };

    if (!isStale && (detecting || !source)) {
        return <MetricSourceState checking={detecting} error={historyError} />;
    }

    if (isStale) {
        return (
            <div className="flex items-center justify-center h-full text-gray-500 p-8">
                <div className="flex items-center gap-2">
                    <ExclamationTriangleIcon className="h-5 w-5 text-yellow-500" />
                    <span>Metrics unavailable for pods from a different context</span>
                </div>
            </div>
        );
    }

    const selectedContainerInfo = containers.find((c: any) => c.name === selectedContainer);
    const selectedContainerKind = selectedContainerInfo?.isSidecarInit ? 'sidecar init' : selectedContainerInfo?.isInit ? 'init' : null;

    return <MetricSourceContext.Provider value={source}>
        <div className="metrics-page h-full flex flex-col overflow-hidden">
            {/* Controls */}
            <div className="flex items-center gap-4 px-4 py-3 border-b border-border shrink-0">
                {/* Container selector */}
                <div className="flex items-center gap-2">
                    <label className="text-xs font-medium text-gray-500 uppercase tracking-wider">
                        Container
                    </label>
                    <div className="relative">
                        <button
                            onClick={() => setDropdownOpen(!dropdownOpen)}
                            className="flex items-center gap-2 px-3 py-1.5 bg-surface border border-border rounded-lg text-sm hover:bg-surface-light transition-colors min-w-[180px]"
                        >
                            <span className="flex-1 text-left text-gray-200">
                                {selectedContainer === 'all' ? 'All Containers' : selectedContainer}
                                {selectedContainerKind && <span className="ml-2 text-xs text-yellow-400">({selectedContainerKind})</span>}
                            </span>
                            <ChevronDownIcon className={`w-4 h-4 text-gray-400 transition-transform ${dropdownOpen ? 'rotate-180' : ''}`} />
                        </button>
                        {dropdownOpen && (
                            <div className="absolute top-full left-0 mt-1 w-full bg-surface border border-border rounded-lg shadow-lg z-10 py-1 max-h-60 overflow-auto">
                                <button
                                    onClick={() => {
                                        setSelectedContainer('all');
                                        setDropdownOpen(false);
                                    }}
                                    className={`w-full px-3 py-2 text-sm text-left hover:bg-white/5 ${
                                        selectedContainer === 'all' ? 'bg-primary/10 text-primary' : 'text-gray-300'
                                    }`}
                                >
                                    All Containers
                                </button>
                                {containers.map((c) => (
                                    <button
                                        key={c.name}
                                        onClick={() => {
                                            setSelectedContainer(c.name);
                                            setDropdownOpen(false);
                                        }}
                                        className={`w-full px-3 py-2 text-sm text-left hover:bg-white/5 ${
                                            c.name === selectedContainer ? 'bg-primary/10 text-primary' : 'text-gray-300'
                                        }`}
                                    >
                                        {c.name}
                                        {(c.isSidecarInit || c.isInit) && <span className="ml-2 text-xs text-yellow-400">({c.isSidecarInit ? 'sidecar init' : 'init'})</span>}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                </div>

                {/* Duration selector */}
                <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1 bg-surface-light rounded-md p-0.5">
                        {DURATIONS.map((d: any) => (
                            <button
                                key={d.value}
                                onClick={() => handleDurationChange(d.value)}
                                className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                                    duration === d.value && !zoomRange
                                        ? 'bg-primary text-white'
                                        : 'text-gray-400 hover:text-white'
                                }`}
                            >
                                {d.label}
                            </button>
                        ))}
                    </div>
                    {zoomRange && (
                        <button onClick={() => setZoomRange(null)}
                            className="flex items-center gap-1 px-2 py-1 text-xs text-blue-400 hover:text-blue-300 transition-colors">
                            <ArrowUturnLeftIcon className="w-3 h-3" /> Reset zoom
                        </button>
                    )}
                    {loading && (
                        <div className="animate-spin rounded-full h-4 w-4 border-2 border-primary border-t-transparent" />
                    )}
                </div>

                {/* Metrics source */}
                <div className="ml-auto text-xs text-gray-500">
                    <span title={source}>{source}</span>
                </div>
            </div>

            {/* Content */}
            <div className="flex-1 overflow-auto p-4">
                {loading && !metricsData && (
                    <div className="flex items-center justify-center h-full text-gray-500">
                        <div className="flex items-center gap-2">
                            <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-primary"></div>
                            Loading metrics...
                        </div>
                    </div>
                )}

                {error && (
                    <div className="flex items-center gap-2 p-4 bg-red-500/10 border border-red-500/30 rounded text-red-400">
                        <ExclamationTriangleIcon className="h-5 w-5" />
                        <span className="text-sm">{error}</span>
                    </div>
                )}

                {metricsData && (
                    <div className="space-y-6">
                        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-gray-300">
                            <span className="text-xs font-medium text-gray-500 uppercase tracking-wider">Effective Pod Request</span>
                            <span>CPU: <span className="text-blue-300">{formatCpu(podReservation.cpuMillis)}</span></span>
                            <span>Memory: <span className="text-purple-300">{formatBytes(podReservation.memBytes)}</span></span>
                        </div>
                        {totals && <section className="space-y-2">
                            <h3 className="font-semibold">Pod total · observed containers</h3>
                            {totals.incomplete && <p className="text-xs text-amber-400">Some samples cover only part of the pod.</p>}
                            <MetricPair kind="Pod" namespace={namespace} name={podName} uid={pod.metadata?.uid}
                                cpu={totals.cpu} memory={totals.memory} markers={filteredMarkers} formatCPU={formatCPU} formatMemory={formatBytes}>
                                <MetricsChart data={totals.cpu} color="stroke-blue-500" label="CPU usage" formatValue={formatCPU}
                                    duration={effectiveDuration} request={podReservation.cpuMillis || null} limit={totals.cpuLimit}
                                    markers={filteredMarkers} onZoomSelect={handleZoomSelect} />
                                <MetricsChart data={totals.memory} color="stroke-purple-500" label="Memory usage" formatValue={formatBytes}
                                    duration={effectiveDuration} request={podReservation.memBytes || null} limit={totals.memoryLimit}
                                    markers={filteredMarkers} onZoomSelect={handleZoomSelect} />
                            </MetricPair>
                        </section>}
                        {metricsData.containers?.map((container: any) => {
                            const resources = getContainerResources(container.container);
                            return (
                                <div key={container.container} className="space-y-4">
                                    {selectedContainer === 'all' && (
                                        <h3 className="text-sm font-medium text-gray-300 border-b border-border pb-2">
                                            {container.container}
                                        </h3>
                                    )}
                                    <MetricPair kind="Pod" namespace={namespace} name={podName} container={container.container} uid={pod.metadata?.uid} cpu={container.cpu} memory={container.memory}
                                        formatCPU={formatCPU} formatMemory={formatBytes} markers={filteredMarkers}>
                                        <MetricsChart
                                            data={container.cpu}
                                            color="stroke-blue-500"
                                            label="CPU Usage"
                                            formatValue={formatCPU}
                                            duration={effectiveDuration}
                                            request={resources.cpuRequest}
                                            limit={resources.cpuLimit}
                                            markers={filteredMarkers}
                                            onZoomSelect={handleZoomSelect}
                                        />
                                        <MetricsChart
                                            data={container.memory}
                                            color="stroke-purple-500"
                                            label="Memory Usage"
                                            formatValue={formatBytes}
                                            duration={effectiveDuration}
                                            markers={filteredMarkers}
                                            request={resources.memRequest}
                                            limit={resources.memLimit}
                                            onZoomSelect={handleZoomSelect}
                                        />
                                    </MetricPair>
                                </div>
                            );
                        })}
                        {!metricsData.containers?.length && (
                            <p className="inspection-message">No container metrics available for this time range</p>
                        )}
                        {metricsData.network && (
                            <div className="metric-supplement pt-2 border-t border-border">
                                <NetworkChart data={metricsData.network} duration={effectiveDuration} onZoomSelect={handleZoomSelect} />
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    </MetricSourceContext.Provider>;
}

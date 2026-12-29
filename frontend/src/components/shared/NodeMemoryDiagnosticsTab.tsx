import { MetricSourceContext } from '~/components/shared/metrics/MetricSourceContext';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUturnLeftIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { GetMetricsEventMarkers } from 'wailsjs/go/app/App';
import { useMetricHistory } from '~/hooks/useMetricHistory';
import { MetricSourceState } from './metrics/MetricSourceState';
import { formatBytes, formatCpu } from '~/utils/formatting';
import { NodeCapacity } from './inspection/NodeCapacity';
import MetricPair from './metrics/MetricPair';
import { MetricsChart } from './metrics/MetricsChart';
import { useUI } from '~/context';
import type { EventMarker } from './metrics/MetricsChart';
import NodeMemoryDiagnostics from './NodeMemoryDiagnosticView';
import { integerTimeRange } from './nodeMemoryDiagnostics';

const DURATIONS = [
    { value: '1h', label: '1h' },
    { value: '6h', label: '6h' },
    { value: '24h', label: '24h' },
    { value: '7d', label: '7d' },
    { value: '30d', label: '30d' },
    { value: 'all', label: 'All' },
];

export default function NodeMemoryDiagnosticsTab({ nodeName, node, isStale }: { nodeName: string; node?: any; isStale: boolean }) {
    const [duration, setDuration] = useState('1h');
    const [eventMarkers, setEventMarkers] = useState<EventMarker[]>([]);
    const [zoomRange, setZoomRange] = useState<{ startMs: number; endMs: number } | null>(null);
    const markerRequestIdRef = useRef(0);

    useEffect(() => {
        const currentMarkerRequestId = ++markerRequestIdRef.current;
        setEventMarkers([]);

        if (!nodeName || isStale) return;

        GetMetricsEventMarkers('', nodeName, 'node', duration)
            .then((markers: EventMarker[]) => {
                if (currentMarkerRequestId === markerRequestIdRef.current) {
                    setEventMarkers(markers || []);
                }
            })
            .catch(() => {
                if (currentMarkerRequestId === markerRequestIdRef.current) {
                    setEventMarkers([]);
                }
            });

        return () => {
            markerRequestIdRef.current++;
        };
    }, [nodeName, duration, isStale]);

    const { source, detecting, historyError, loading, error, data: diagnosticsData } =
        useMetricHistory('nodeMemory', { name: nodeName }, duration, zoomRange, isStale);

    const { setDetailTab } = useUI();
    const nodeHistory = useMetricHistory('node', { name: nodeName }, duration, zoomRange, isStale);
    const formatCoreUsage = (value: number) => formatCpu(value * 1000);
    const conditions = useMemo(() => (node?.status?.conditions || []).flatMap((condition: any) => {
        const timestamp = Date.parse(condition.lastTransitionTime);
        if (!Number.isFinite(timestamp)) return [];
        return [{ timestamp, reason: `${condition.type} · ${condition.status}`, message: condition.message || '',
            kind: 'Node', severity: 'info' }];
    }), [node]);
    const handleZoomSelect = useCallback((startMs: number, endMs: number) => setZoomRange(integerTimeRange(startMs, endMs)), []);
    const handleDurationChange = useCallback((nextDuration: string) => {
        setDuration(nextDuration);
        setZoomRange(null);
    }, []);
    const filteredMarkers = useMemo(() => zoomRange ? eventMarkers.filter(marker => marker.timestamp >= zoomRange.startMs && marker.timestamp <= zoomRange.endMs) : eventMarkers, [eventMarkers, zoomRange]);

    const available = diagnosticsData?.memory?.kubeletAvailable?.length
        ? diagnosticsData.memory.kubeletAvailable : diagnosticsData?.memory?.available;
    const markerSet = useMemo(() => {
        const lower = zoomRange?.startMs ?? diagnosticsData?.rangeStartMs;
        const upper = zoomRange?.endMs ?? diagnosticsData?.rangeEndMs;
        return [...filteredMarkers, ...conditions.filter((m: EventMarker) =>
            (!lower || m.timestamp >= lower) && (!upper || m.timestamp <= upper))].sort((a,b) => a.timestamp - b.timestamp);
    }, [filteredMarkers, conditions, diagnosticsData, zoomRange]);

    if (!isStale && (detecting || !source)) {
        return <MetricSourceState checking={detecting} error={historyError} />;
    }

    if (isStale) return <div className="flex h-full items-center justify-center p-8 text-gray-500"><ExclamationTriangleIcon className="mr-2 h-5 w-5 text-yellow-500" /><span>Diagnostics unavailable for resources from a different context</span></div>;

    return <MetricSourceContext.Provider value={source}>
        <div className="metrics-page flex h-full flex-col overflow-hidden">
            <div className="flex shrink-0 items-center gap-4 border-b border-border px-4 py-3">
                <div className="flex items-center gap-2"><div className="flex items-center gap-1 rounded-md bg-surface-light p-0.5">{DURATIONS.map(option => <button key={option.value} onClick={() => handleDurationChange(option.value)} className={`rounded px-3 py-1 text-xs font-medium transition-colors ${duration === option.value && !zoomRange ? 'bg-primary text-white' : 'text-gray-400 hover:text-white'}`}>{option.label}</button>)}</div>{zoomRange && <button onClick={() => setZoomRange(null)} className="flex items-center gap-1 px-2 py-1 text-xs text-blue-400 transition-colors hover:text-blue-300"><ArrowUturnLeftIcon className="h-3 w-3" />Reset zoom</button>}{loading && <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />}</div>
                <div className="ml-auto text-xs text-gray-500"><span title={source}>{source}</span></div>
            </div>
            <div className="flex-1 overflow-auto p-4">
                {loading && !diagnosticsData && <div className="flex h-full items-center justify-center text-gray-500"><div className="mr-2 h-5 w-5 animate-spin rounded-full border-b-2 border-primary" />Loading diagnostics...</div>}
                {error && <div className="mb-4 flex items-center gap-2 rounded border border-red-500/30 bg-red-500/10 p-4 text-red-400"><ExclamationTriangleIcon className="h-5 w-5" /><span className="text-sm">{error}</span></div>}
                <h3 className="font-semibold mb-2">CPU usage and available memory</h3>
                {nodeHistory.error && <p className="inspection-message warning">CPU history · {nodeHistory.error}</p>}
                <MetricPair name={nodeName} kind="Node" uid={node?.metadata?.uid} cpu={nodeHistory.data?.cpu?.usage}
                    memory={available} memoryLabel="Available memory" markers={markerSet}
                    formatCPU={formatCoreUsage} formatMemory={formatBytes}>
                    <MetricsChart data={nodeHistory.data?.cpu?.usage} color="stroke-blue-500" label="CPU usage"
                        formatValue={formatCoreUsage} duration={duration} markers={markerSet} onZoomSelect={handleZoomSelect} />
                    <MetricsChart data={available} color="stroke-teal-500"
                        label={diagnosticsData?.memory?.kubeletAvailable?.length ? 'Kubelet available' : 'Available memory'}
                        formatValue={formatBytes} duration={duration} markers={markerSet} onZoomSelect={handleZoomSelect} />
                </MetricPair>
                {node && <details className="my-4">
                    <summary className="cursor-pointer mb-2">Current pod requests and node usage</summary>
                    <NodeCapacity node={node} stale={isStale} onHistory={() => setDetailTab('node', 'metrics')} />
                </details>}
                {diagnosticsData && <NodeMemoryDiagnostics memory={diagnosticsData.memory} contributors={diagnosticsData.memoryContributors ?? []} rangeStartMs={Number(diagnosticsData.rangeStartMs)} rangeEndMs={Number(diagnosticsData.rangeEndMs)} stepMs={Number(diagnosticsData.stepMs)} markers={markerSet} onZoomSelect={handleZoomSelect} />}
            </div>
        </div>
    </MetricSourceContext.Provider>;
}

import { CountChart, NetworkChart } from './metrics/SupplementalCharts';
import MetricPair from './metrics/MetricPair';
import { MetricSourceContext } from '~/components/shared/metrics/MetricSourceContext';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { ExclamationTriangleIcon, ArrowUturnLeftIcon } from '@heroicons/react/24/outline';
import { GetMetricsEventMarkers } from 'wailsjs/go/app/App';
import { useMetricHistory } from '~/hooks/useMetricHistory';
import { MetricSourceState } from './metrics/MetricSourceState';
import { formatBytes } from '~/utils/formatting';
import { MetricsChart, type EventMarker } from './metrics/MetricsChart';

const DURATIONS = [
    { value: '1h', label: '1h' },
    { value: '6h', label: '6h' },
    { value: '24h', label: '24h' },
    { value: '7d', label: '7d' },
    { value: '30d', label: '30d' },
];

export default function NamespaceMetricsTab({ namespace, isStale }: { namespace: any; isStale: boolean }) {
    const [duration, setDuration] = useState('1h');
    const [eventMarkers, setEventMarkers] = useState<EventMarker[]>([]);
    const [zoomRange, setZoomRange] = useState<{ startMs: number; endMs: number } | null>(null);

    const namespaceName = namespace.metadata?.name;

    const { source, detecting, historyError, loading, error, data: metricsData } =
        useMetricHistory('namespace', { namespace: namespaceName }, duration, zoomRange, isStale);

    // Fetch event markers
    useEffect(() => {
        if (!namespaceName || isStale) return;
        let active = true;
        setEventMarkers([]);
        GetMetricsEventMarkers('', namespaceName, 'namespace', duration)
            .then((m: EventMarker[]) => { if (active) setEventMarkers(m || []); })
            .catch(() => {});
        return () => { active = false; };
    }, [namespaceName, duration, isStale]);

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

    const formatCPU = (value: number) => {
        if (value == null || isNaN(value)) return '-';
        if (value < 1) return `${(value * 1000).toFixed(0)}µ`;
        if (value < 1000) return `${value.toFixed(0)}m`;
        return `${(value / 1000).toFixed(2)} cores`;
    };

    if (!isStale && (detecting || !source)) {
        return <MetricSourceState checking={detecting} error={historyError} />;
    }

    if (isStale) {
        return (
            <div className="flex items-center justify-center h-full text-gray-500 p-8">
                <ExclamationTriangleIcon className="h-5 w-5 text-yellow-500 mr-2" />
                <span>Metrics unavailable for resources from a different context</span>
            </div>
        );
    }

    return <MetricSourceContext.Provider value={source}>
        <div className="metrics-page h-full flex flex-col overflow-hidden">
            <div className="flex items-center gap-4 px-4 py-3 border-b border-border shrink-0">
                <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1 bg-surface-light rounded-md p-0.5">
                        {DURATIONS.map((d: any) => (
                            <button key={d.value} onClick={() => handleDurationChange(d.value)}
                                className={`px-3 py-1 text-xs font-medium rounded transition-colors ${duration === d.value && !zoomRange ? 'bg-primary text-white' : 'text-gray-400 hover:text-white'}`}>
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
                    {loading && <div className="animate-spin rounded-full h-4 w-4 border-2 border-primary border-t-transparent" />}
                </div>
                <div className="ml-auto text-xs text-gray-500">
                    <span title={source}>{source}</span>
                </div>
            </div>

            <div className="flex-1 overflow-auto p-4">
                {loading && !metricsData && (
                    <div className="flex items-center justify-center h-full text-gray-500">
                        <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-primary mr-2"></div>
                        Loading metrics...
                    </div>
                )}

                {error && (
                    <div className="flex items-center gap-2 p-4 bg-red-500/10 border border-red-500/30 rounded text-red-400 mb-4">
                        <ExclamationTriangleIcon className="h-5 w-5" />
                        <span className="text-sm">{error}</span>
                    </div>
                )}

                {metricsData && (
                    <div className="space-y-6">
                        <MetricPair kind="Namespace" name={namespaceName} uid={namespace.metadata?.uid} cpu={metricsData.cpu} memory={metricsData.memory}
                            formatCPU={formatCPU} formatMemory={formatBytes} markers={filteredMarkers}>
                            <MetricsChart data={metricsData.cpu} color="stroke-blue-500" label="CPU Usage (Total)" formatValue={formatCPU} duration={effectiveDuration} markers={filteredMarkers} onZoomSelect={handleZoomSelect} />
                            <MetricsChart data={metricsData.memory} color="stroke-purple-500" label="Memory Usage (Total)" formatValue={formatBytes} duration={effectiveDuration} markers={filteredMarkers} onZoomSelect={handleZoomSelect} />
                        </MetricPair>
                        <div className="metric-supplement">
                            <NetworkChart data={metricsData.network} duration={effectiveDuration} onZoomSelect={handleZoomSelect} />
                            <CountChart data={metricsData.podCount} label="Pod Count" duration={effectiveDuration} onZoomSelect={handleZoomSelect} />
                        </div>
                    </div>
                )}
            </div>
        </div>
    </MetricSourceContext.Provider>;
}

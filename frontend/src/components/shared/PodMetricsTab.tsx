import MetricPair from './metrics/MetricPair';
import { sumObserved } from './metrics/aligned';
import { MetricSourceContext, MetricSourceCaption } from '~/components/shared/metrics/MetricSourceContext';
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { ExclamationTriangleIcon, ChevronDownIcon } from '@heroicons/react/24/outline';
import { ArrowUturnLeftIcon } from '@heroicons/react/24/outline';
import { GetMetricsEventMarkers } from 'wailsjs/go/app/App';
import { useMetricHistory } from '~/hooks/useMetricHistory';
import { MetricSourceState } from './metrics/MetricSourceState';
import { formatBytes, formatCpu, formatChartTime as formatTime } from '~/utils/formatting';
import { getPodResourceRequests, parseCpuQuantity, parseMemoryQuantity } from '~/utils/resourceQuantities';
import { MetricsChart, MARKER_COLORS, type EventMarker } from './metrics/MetricsChart';

const parseOptionalCPU = (value: any) => value ? parseCpuQuantity(String(value)) : null;
const parseOptionalMemory = (value: any) => value ? parseMemoryQuantity(String(value)) : null;

// Network I/O chart with bandwidth and packets view toggle
const NetworkChartBody = React.memo(({ data, duration }: { data: any; duration: string }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
    const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
    const [viewMode, setViewMode] = useState('bandwidth'); // 'bandwidth' or 'packets'
    const [containerWidth, setContainerWidth] = useState(500);

    // Track container size for responsive width
    useEffect(() => {
        if (!containerRef.current) return;
        const observer = new ResizeObserver(entries => {
            const entry = entries[0];
            if (entry) {
                setContainerWidth(entry.contentRect.width);
            }
        });
        observer.observe(containerRef.current);
        return () => observer.disconnect();
    }, []);

    const hasRxBytes = data?.receiveBytes?.length > 0;
    const hasTxBytes = data?.transmitBytes?.length > 0;
    const hasRxPackets = data?.receivePackets?.length > 0;
    const hasTxPackets = data?.transmitPackets?.length > 0;


    // Select data based on view mode
    const isBandwidthView = viewMode === 'bandwidth';
    const rx = isBandwidthView ? (data.receiveBytes || []) : (data.receivePackets || []);
    const tx = isBandwidthView ? (data.transmitBytes || []) : (data.transmitPackets || []);
    const rxDropped = data.receiveDropped || [];
    const txDropped = data.transmitDropped || [];
    const hasRx = isBandwidthView ? hasRxBytes : hasRxPackets;
    const hasTx = isBandwidthView ? hasTxBytes : hasTxPackets;

    const allValues = [...rx.map((d: any) => d.value), ...tx.map((d: any) => d.value)];
    const max = Math.max(...allValues, 1);
    const yMax = max * 1.1;
    const yRange = yMax || 1;

    const width = Math.max(300, containerWidth);
    const height = 200;
    const paddingLeft = 60;
    const paddingRight = 20;
    const paddingTop = 20;
    const paddingBottom = 30;
    const chartWidth = width - paddingLeft - paddingRight;
    const chartHeight = height - paddingTop - paddingBottom;

    const baseData = hasRx ? rx : tx;
    const generatePoints = (dataPoints: any[]) => {
        return dataPoints.map((d: any, i: number) => {
            const x = paddingLeft + (i / Math.max(1, dataPoints.length - 1)) * chartWidth;
            const y = paddingTop + chartHeight - (d.value / yRange) * chartHeight;
            return { x, y, value: d.value, timestamp: d.timestamp };
        });
    };

    const rxPoints = hasRx ? generatePoints(rx) : [];
    const txPoints = hasTx ? generatePoints(tx) : [];

    const createPath = (points: any[]) => points.map((p: any, i: number) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');

    const handleMouseMove = useCallback((e: any) => {
        if (!containerRef.current) return;
        const rect = containerRef.current.getBoundingClientRect();
        const zoom = parseFloat(document.body.style.zoom) || 1;
        const mouseX = e.clientX / zoom;
        const mouseY = e.clientY / zoom;

        const viewBoxAspect = width / height;
        const containerAspect = rect.width / rect.height;
        let svgRenderWidth;
        if (containerAspect > viewBoxAspect) {
            svgRenderWidth = rect.height * viewBoxAspect;
        } else {
            svgRenderWidth = rect.width;
        }

        const svgX = ((mouseX - rect.left) / svgRenderWidth) * width;
        if (svgX >= paddingLeft && svgX <= width - paddingRight) {
            const chartX = svgX - paddingLeft;
            const index = Math.round((chartX / chartWidth) * (baseData.length - 1));
            setHoveredIndex(Math.max(0, Math.min(baseData.length - 1, index)));
            setMousePos({ x: mouseX - rect.left, y: mouseY - rect.top });
        } else {
            setHoveredIndex(null);
        }
    }, [baseData.length, chartWidth]);

    const formatRate = (value: number) => {
        if (value == null || isNaN(value)) return '-';
        return `${formatBytes(value)}/s`;
    };

    const formatPacketRate = (value: number) => {
        if (value == null || isNaN(value)) return '-';
        if (value >= 1000000) return `${(value / 1000000).toFixed(1)}M/s`;
        if (value >= 1000) return `${(value / 1000).toFixed(1)}K/s`;
        return `${Math.round(value)}/s`;
    };

    const currentRx = rx[rx.length - 1]?.value || 0;
    const currentTx = tx[tx.length - 1]?.value || 0;
    const currentRxDropped = rxDropped[rxDropped.length - 1]?.value || 0;
    const currentTxDropped = txDropped[txDropped.length - 1]?.value || 0;
    const hoveredRxPoint = hoveredIndex !== null && rxPoints[hoveredIndex];
    const hoveredTxPoint = hoveredIndex !== null && txPoints[hoveredIndex];
    const hoveredRxDropped = hoveredIndex !== null && rxDropped[hoveredIndex];
    const hoveredTxDropped = hoveredIndex !== null && txDropped[hoveredIndex];

    const formatValue = isBandwidthView ? formatRate : formatPacketRate;

    // Y axis ticks
    const yTicks = Array.from({ length: 5 }, (_, i) => {
        const value = (yRange * i) / 4;
        const y = paddingTop + chartHeight - (i / 4) * chartHeight;
        return { value, y };
    });

    // X axis ticks
    const xTickIndices = baseData.length > 0 ? [0, Math.floor(baseData.length / 2), baseData.length - 1] : [];
    const xTicks = xTickIndices.map((i: any) => ({
        timestamp: baseData[i]?.timestamp,
        x: paddingLeft + (i / Math.max(1, baseData.length - 1)) * chartWidth
    }));

    return (
        <div className="relative">
            <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-3">
                    <span className="text-sm font-medium text-gray-300">Network I/O</span>
                    {/* View toggle */}
                    <div className="flex items-center gap-0.5 bg-gray-800 rounded p-0.5">
                        <button
                            onClick={() => setViewMode('bandwidth')}
                            className={`px-1.5 py-0.5 text-[10px] rounded transition-colors ${
                                viewMode === 'bandwidth'
                                    ? 'bg-gray-600 text-white'
                                    : 'text-gray-400 hover:text-gray-300'
                            }`}
                        >
                            Bytes
                        </button>
                        <button
                            onClick={() => setViewMode('packets')}
                            className={`px-1.5 py-0.5 text-[10px] rounded transition-colors ${
                                viewMode === 'packets'
                                    ? 'bg-gray-600 text-white'
                                    : 'text-gray-400 hover:text-gray-300'
                            }`}
                        >
                            Packets
                        </button>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                        {hasRx && (
                            <span className="flex items-center gap-1 text-cyan-400">
                                <span className="w-3 h-0.5 bg-cyan-500"></span>
                                RX
                            </span>
                        )}
                        {hasTx && (
                            <span className="flex items-center gap-1 text-yellow-400">
                                <span className="w-3 h-0.5 bg-yellow-500"></span>
                                TX
                            </span>
                        )}
                    </div>
                </div>
                <div className="text-xs flex items-center gap-2">
                    {hasRx && <span className="text-cyan-400">↓{formatValue(currentRx)}</span>}
                    {hasTx && <span className="text-yellow-400">↑{formatValue(currentTx)}</span>}
                    {!isBandwidthView && (currentRxDropped > 0 || currentTxDropped > 0) && (
                        <span className="text-red-400" title="Dropped packets">
                            ⚠ {formatPacketRate(currentRxDropped + currentTxDropped)} dropped
                        </span>
                    )}
                </div>
            </div>
            <div ref={containerRef} className="h-56 bg-background rounded border border-border relative"
                onMouseMove={handleMouseMove} onMouseLeave={() => setHoveredIndex(null)}>
                <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMinYMin meet" className="w-full h-full">
                    {/* Y axis grid lines */}
                    {yTicks.map((tick: any, i: number) => (
                        <g key={i}>
                            <line x1={paddingLeft} y1={tick.y} x2={width - paddingRight} y2={tick.y}
                                className="stroke-gray-700" strokeWidth="0.5" strokeDasharray={i === 0 ? "0" : "2,2"} />
                            <text x={paddingLeft - 8} y={tick.y + 3} textAnchor="end" className="fill-gray-500" fontSize="9">
                                {formatValue(tick.value)}
                            </text>
                        </g>
                    ))}

                    {/* X axis labels */}
                    {xTicks.map((tick: any, i: number) => (
                        <text key={i} x={tick.x} y={height - 8} textAnchor="middle" className="fill-gray-500" fontSize="9">
                            {tick.timestamp ? new Date(tick.timestamp).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : ''}
                        </text>
                    ))}

                    {/* Axes */}
                    <line x1={paddingLeft} y1={paddingTop} x2={paddingLeft} y2={paddingTop + chartHeight} className="stroke-gray-600" strokeWidth="1" />
                    <line x1={paddingLeft} y1={paddingTop + chartHeight} x2={width - paddingRight} y2={paddingTop + chartHeight} className="stroke-gray-600" strokeWidth="1" />

                    {/* RX line (cyan) */}
                    {rxPoints.length > 0 && (
                        <path d={createPath(rxPoints)} fill="none" className="stroke-cyan-500" strokeWidth="2" strokeLinecap="round" />
                    )}

                    {/* TX line (yellow) */}
                    {txPoints.length > 0 && (
                        <path d={createPath(txPoints)} fill="none" className="stroke-yellow-500" strokeWidth="2" strokeLinecap="round" />
                    )}

                    {hoveredRxPoint && (
                        <circle cx={hoveredRxPoint.x} cy={hoveredRxPoint.y} r="4"
                            className="fill-cyan-500" stroke="white" strokeWidth="2" />
                    )}
                    {hoveredTxPoint && (
                        <circle cx={hoveredTxPoint.x} cy={hoveredTxPoint.y} r="4"
                            className="fill-yellow-500" stroke="white" strokeWidth="2" />
                    )}
                </svg>
                {(hoveredRxPoint || hoveredTxPoint) && (
                    <div className="absolute z-10 pointer-events-none bg-surface border border-border rounded-lg shadow-lg px-3 py-2"
                        style={{ left: Math.min(mousePos.x + 10, (containerRef.current?.offsetWidth ?? 0) - 160 || 0), top: mousePos.y - 70 }}>
                        <MetricSourceCaption />
                        <div className="text-xs text-gray-400 mb-1">
                            {(hoveredRxPoint as any)?.timestamp ? new Date((hoveredRxPoint as any).timestamp).toLocaleString() : ''}
                        </div>
                        {hoveredRxPoint && <div className="text-cyan-400">RX: {formatValue(hoveredRxPoint.value)}</div>}
                        {hoveredTxPoint && <div className="text-yellow-400">TX: {formatValue(hoveredTxPoint.value)}</div>}
                        {!isBandwidthView && (hoveredRxDropped || hoveredTxDropped) && (
                            <div className="text-red-400 text-[10px] mt-0.5">
                                Dropped: ↓{formatPacketRate(hoveredRxDropped?.value || 0)} ↑{formatPacketRate(hoveredTxDropped?.value || 0)}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
});

function NetworkChart(props: React.ComponentProps<typeof NetworkChartBody>) {
    const { data } = props;
    if (![data?.receiveBytes, data?.transmitBytes, data?.receivePackets, data?.transmitPackets].some(values => values?.length)) {
        return (
            <div className="relative">
                <div className="text-sm font-medium text-gray-300 mb-2">Network I/O</div>
                <div className="h-56 flex items-center justify-center text-gray-500 text-sm bg-background rounded border border-border">
                    No data available
                </div>
            </div>
        );
    }
    return <NetworkChartBody {...props} />;
}

// Duration options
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
        return `${(value / 1000).toFixed(2)}`;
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
                        {metricsData.containers && metricsData.containers.length > 0 ? (
                            <>
                                {metricsData.containers.map((container: any) => {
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
                                {/* Network metrics (pod-level) */}
                                {metricsData.network && (
                                    <div className="pt-2 border-t border-border">
                                        <div className="metric-supplement">
                                            <NetworkChart
                                                data={metricsData.network}
                                                duration={duration}
                                            />
                                        </div>
                                    </div>
                                )}
                            </>
                        ) : (
                            <div className="flex items-center justify-center h-48 text-gray-500">
                                No metrics data available for this time range
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    </MetricSourceContext.Provider>;
}

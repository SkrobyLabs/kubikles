import { CountChart, NetworkChart } from './metrics/SupplementalCharts';
import MetricPair from './metrics/MetricPair';
import { orderedSamples } from './metrics/aligned';
import { useHistoryPlot } from './metrics/useHistoryPlot';
import { utcTime } from '~/components/layout/Evidence';
import { MetricSourceContext, MetricSourceCaption } from '~/components/shared/metrics/MetricSourceContext';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { ExclamationTriangleIcon, ArrowUturnLeftIcon } from '@heroicons/react/24/outline';
import { GetMetricsEventMarkers } from 'wailsjs/go/app/App';
import { useMetricHistory } from '~/hooks/useMetricHistory';
import { MetricSourceState } from './metrics/MetricSourceState';
import { formatBytes, formatChartTime as formatTime } from '~/utils/formatting';
import { MARKER_COLORS, type EventMarker } from './metrics/MetricsChart';

// Node resource chart with toggleable scheduling lines. The memory variant also
// exposes OS and kubelet pressure signals so low requests can be compared with
// the memory the kernel and root cgroup actually account for.
// Memoized to prevent re-renders when parent updates with same props
const NodeResourceChartBody = React.memo(({ data, color, label, formatValue, duration, memoryDetails = false, markers, onZoomSelect }: { data: any; color: string; label: string; formatValue: (value: number) => string; duration: string; memoryDetails?: boolean; markers?: EventMarker[]; onZoomSelect?: (startMs: number, endMs: number) => void }) => {
    const [showCommitted, setShowCommitted] = useState(!memoryDetails);
    const [showReserved, setShowReserved] = useState(false);
    const [showAvailable, setShowAvailable] = useState(true);
    const [showKubeletAvailable, setShowKubeletAvailable] = useState(true);
    const [showWorkingSet, setShowWorkingSet] = useState(true);
    const [showPageCache, setShowPageCache] = useState(false);
    const [showSlab, setShowSlab] = useState(false);
    const [showSharedMemory, setShowSharedMemory] = useState(false);
    const [showMarkers, setShowMarkers] = useState(true);
    const {
        containerRef, width, height, paddingLeft, paddingRight, paddingTop, chartHeight,
        x, xTicks, cursorX, markerPositions, nearby, isDragging, dragStartIndex, dragEndIndex, hoveredIndex,
        tooltipStyle, handleMouseMove, handleMouseDown, handleMouseUp, handleMouseLeave,
    } = useHistoryPlot(data.usage, markers, onZoomSelect);
    const hoveredMarker = showMarkers ? nearby : undefined;

    const hasAllocatable = data?.allocatable?.length > 0;
    const hasReserved = data?.reserved?.length > 0;
    const hasCommitted = data?.committed?.length > 0;
    const hasAvailable = memoryDetails && data?.available?.length > 0;
    const hasKubeletAvailable = memoryDetails && data?.kubeletAvailable?.length > 0;
    const hasWorkingSet = memoryDetails && data?.workingSet?.length > 0;
    const hasPageCache = memoryDetails && data?.pageCache?.length > 0;
    const hasSlab = memoryDetails && data?.slab?.length > 0;
    const hasSharedMemory = memoryDetails && data?.sharedMemory?.length > 0;

    const usage = data.usage;
    const allocatable = data.allocatable || [];
    const reserved = data.reserved || [];
    const committed = data.committed || [];
    const available = data.available || [];
    const kubeletAvailable = data.kubeletAvailable || [];
    const workingSet = data.workingSet || [];
    const pageCache = data.pageCache || [];
    const slab = data.slab || [];
    const sharedMemory = data.sharedMemory || [];

    // Calculate Y-axis bounds
    const allValues = [
        ...usage.map((d: any) => d.value),
        ...allocatable.map((d: any) => d.value),
        ...(showReserved ? reserved.map((d: any) => d.value) : []),
        ...(showCommitted ? committed.map((d: any) => d.value) : []),
        ...(showAvailable ? available.map((d: any) => d.value) : []),
        ...(showKubeletAvailable ? kubeletAvailable.map((d: any) => d.value) : []),
        ...(showWorkingSet ? workingSet.map((d: any) => d.value) : []),
        ...(showPageCache ? pageCache.map((d: any) => d.value) : []),
        ...(showSlab ? slab.map((d: any) => d.value) : []),
        ...(showSharedMemory ? sharedMemory.map((d: any) => d.value) : [])
    ];
    const max = Math.max(...allValues) || 1;
    const min = 0;
    const range = max - min || 1;
    const yMin = 0;
    const yMax = max * 1.05;
    const yRange = yMax - yMin || 1;

    // Generate points for lines
    const generatePoints = (dataPoints: any[]) => {
        return dataPoints.map((d: any) => {
            const y = paddingTop + chartHeight - ((d.value - yMin) / yRange) * chartHeight;
            return { x: x(d.timestamp), y, value: d.value, timestamp: d.timestamp };
        });
    };

    const usagePoints = generatePoints(usage);
    const allocatablePoints = hasAllocatable ? generatePoints(allocatable) : [];
    const reservedPoints = hasReserved ? generatePoints(reserved) : [];
    const committedPoints = hasCommitted ? generatePoints(committed) : [];
    const availablePoints = hasAvailable ? generatePoints(available) : [];
    const kubeletAvailablePoints = hasKubeletAvailable ? generatePoints(kubeletAvailable) : [];
    const workingSetPoints = hasWorkingSet ? generatePoints(workingSet) : [];
    const pageCachePoints = hasPageCache ? generatePoints(pageCache) : [];
    const slabPoints = hasSlab ? generatePoints(slab) : [];
    const sharedMemoryPoints = hasSharedMemory ? generatePoints(sharedMemory) : [];

    const createPath = (points: any[]) => points.map((p: any, i: number) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');

    const usagePath = createPath(usagePoints);
    const areaPath = `${usagePath} L ${usagePoints[usagePoints.length - 1].x} ${paddingTop + chartHeight} L ${usagePoints[0].x} ${paddingTop + chartHeight} Z`;

    // Y axis ticks
    const yTicks = Array.from({ length: 5 }, (_, i) => {
        const value = yMin + (yRange * i) / 4;
        const y = paddingTop + chartHeight - (i / 4) * chartHeight;
        return { value, y };
    });

    const currentUsage = usage[usage.length - 1]?.value || 0;
    const hoveredPoint = hoveredIndex !== null ? usagePoints[hoveredIndex] : null;
    // Some providers omit intervals from individual signals. Never show a
    // neighboring sample as though it were recorded at the cursor time.
    const matching = (points: typeof usagePoints) => hoveredPoint
        ? points.find(point => point.timestamp === hoveredPoint.timestamp) : undefined;
    const hoveredAllocatable = matching(allocatablePoints);
    const hoveredReserved = matching(reservedPoints);
    const hoveredCommitted = matching(committedPoints);
    const hoveredAvailable = matching(availablePoints);
    const hoveredKubeletAvailable = matching(kubeletAvailablePoints);
    const hoveredWorkingSet = matching(workingSetPoints);
    const hoveredPageCache = matching(pageCachePoints);
    const hoveredSlab = matching(slabPoints);
    const hoveredSharedMemory = matching(sharedMemoryPoints);

    return (
        <div className="relative">
            <div className="flex items-start justify-between gap-3 mb-2">
                <div className="flex items-start gap-3 min-w-0">
                    <span className="text-sm font-medium text-gray-300 shrink-0 pt-0.5">{label}</span>
                    {/* Legend - clickable to toggle */}
                    <div className="flex flex-wrap items-center gap-1 text-xs">
                        <span
                            className="flex items-center gap-1 text-blue-400"
                            title={memoryDetails ? 'MemTotal minus MemAvailable; falls back to summed pod working sets when node-exporter is unavailable' : undefined}
                        >
                            <span className="w-3 h-0.5 bg-blue-500"></span>
                            {memoryDetails ? 'Used' : 'Usage'}
                        </span>
                        <span className="flex items-center gap-1 text-gray-400">
                            <span className="w-3 h-0.5 bg-gray-500 border-dashed"></span>
                            Allocatable
                        </span>
                        {hasAvailable && (
                            <button
                                aria-pressed={showAvailable}
                                onClick={() => setShowAvailable(!showAvailable)}
                                className={`flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors hover:bg-white/10`}
                                title="Linux MemAvailable: the kernel estimate of memory available without swapping"
                            >
                                <span className={`w-3 h-0.5 ${showAvailable ? 'bg-emerald-500' : 'bg-gray-500'}`}></span>
                                <span className={showAvailable ? 'text-emerald-400' : 'text-gray-500'}>OS available</span>
                            </button>
                        )}
                        {hasKubeletAvailable && (
                            <button
                                aria-pressed={showKubeletAvailable}
                                onClick={() => setShowKubeletAvailable(!showKubeletAvailable)}
                                className={`flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors hover:bg-white/10`}
                                title="Kubelet eviction estimate: node capacity minus the root-cgroup working set"
                            >
                                <span className={`w-3 h-0.5 border-t border-dashed ${showKubeletAvailable ? 'border-lime-400' : 'border-gray-500'}`}></span>
                                <span className={showKubeletAvailable ? 'text-lime-300' : 'text-gray-500'}>Eviction available</span>
                            </button>
                        )}
                        {hasWorkingSet && (
                            <button
                                aria-pressed={showWorkingSet}
                                onClick={() => setShowWorkingSet(!showWorkingSet)}
                                className={`flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors hover:bg-white/10`}
                                title="Root-cgroup working set used by kubelet to estimate memory.available"
                            >
                                <span className={`w-3 h-0.5 ${showWorkingSet ? 'bg-purple-500' : 'bg-gray-500'}`}></span>
                                <span className={showWorkingSet ? 'text-purple-400' : 'text-gray-500'}>Root working set</span>
                            </button>
                        )}
                        {hasPageCache && (
                            <button
                                aria-pressed={showPageCache}
                                onClick={() => setShowPageCache(!showPageCache)}
                                className={`flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors hover:bg-white/10`}
                                title="Filesystem page cache and block-device buffers; generally reclaimable"
                            >
                                <span className={`w-3 h-0.5 ${showPageCache ? 'bg-cyan-500' : 'bg-gray-500'}`}></span>
                                <span className={showPageCache ? 'text-cyan-400' : 'text-gray-500'}>Page cache</span>
                            </button>
                        )}
                        {hasSlab && (
                            <button
                                aria-pressed={showSlab}
                                onClick={() => setShowSlab(!showSlab)}
                                className={`flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors hover:bg-white/10`}
                                title="Kernel slab allocations"
                            >
                                <span className={`w-3 h-0.5 ${showSlab ? 'bg-rose-500' : 'bg-gray-500'}`}></span>
                                <span className={showSlab ? 'text-rose-400' : 'text-gray-500'}>Slab</span>
                            </button>
                        )}
                        {hasSharedMemory && (
                            <button
                                aria-pressed={showSharedMemory}
                                onClick={() => setShowSharedMemory(!showSharedMemory)}
                                className={`flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors hover:bg-white/10`}
                                title="Shared memory, including memory-backed tmpfs filesystems"
                            >
                                <span className={`w-3 h-0.5 ${showSharedMemory ? 'bg-pink-500' : 'bg-gray-500'}`}></span>
                                <span className={showSharedMemory ? 'text-pink-400' : 'text-gray-500'}>Shmem/tmpfs</span>
                            </button>
                        )}
                        {hasReserved && (
                            <button
                                aria-pressed={showReserved}
                                onClick={() => setShowReserved(!showReserved)}
                                className={`flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors hover:bg-white/10`}
                                title={showReserved ? 'Hide reserved line' : 'Show reserved line'}
                            >
                                <span className={`w-3 h-0.5 ${showReserved ? 'bg-yellow-500' : 'bg-gray-500'}`}></span>
                                <span className={showReserved ? 'text-yellow-400' : 'text-gray-500'}>Reserved</span>
                            </button>
                        )}
                        {hasCommitted && (
                            <button
                                aria-pressed={showCommitted}
                                onClick={() => setShowCommitted(!showCommitted)}
                                className={`flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors hover:bg-white/10`}
                                title={showCommitted ? 'Hide committed line' : 'Show committed line'}
                            >
                                <span className={`w-3 h-0.5 ${showCommitted ? 'bg-orange-500' : 'bg-gray-500'}`}></span>
                                <span className={showCommitted ? 'text-orange-400' : 'text-gray-500'}>Committed</span>
                            </button>
                        )}
                        {markerPositions.length > 0 && (
                            <button
                                aria-pressed={showMarkers}
                                onClick={() => setShowMarkers(!showMarkers)}
                                className={`flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors hover:bg-white/10`}
                                title={showMarkers ? 'Hide event markers' : 'Show event markers'}
                            >
                                <span className={`w-1.5 h-1.5 rotate-45 ${showMarkers ? 'bg-amber-500' : 'bg-gray-500'}`}></span>
                                <span className={showMarkers ? 'text-amber-400' : 'text-gray-500'}>Events</span>
                                <span className={`text-[10px] px-1 rounded-full ${showMarkers ? 'bg-amber-500/20 text-amber-400' : 'bg-gray-700 text-gray-500'}`}>{markerPositions.length}</span>
                            </button>
                        )}
                    </div>
                </div>
                <span className="text-sm text-gray-400 shrink-0">
                    Current{memoryDetails ? ' used' : ''}: <span className={`font-medium ${color.replace('stroke-', 'text-')}`}>
                        {formatValue(currentUsage)}
                    </span>
                </span>
            </div>
            <div
                ref={containerRef}
                className={`metric-graph bg-background rounded border border-border relative ${onZoomSelect ? 'cursor-crosshair' : ''}`}
                onMouseMove={handleMouseMove}
                onMouseDown={handleMouseDown}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseLeave}
            >
                <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="w-full h-full select-none">
                    {/* Y axis grid lines */}
                    {yTicks.map((tick: any, i: number) => (
                        <g key={i}>
                            <line
                                x1={paddingLeft}
                                y1={tick.y}
                                x2={width - paddingRight}
                                y2={tick.y}
                                className="stroke-gray-700"
                                strokeWidth="0.5"
                                strokeDasharray={i === 0 ? "0" : "2,2"}
                            />
                            <text
                                x={paddingLeft - 8}
                                y={tick.y + 4}
                                textAnchor="end"
                                className="fill-gray-500"
                                fontSize="11"
                            >
                                {formatValue(tick.value)}
                            </text>
                        </g>
                    ))}

                    {/* X axis labels */}
                    {xTicks.map((tick: any, i: number) => (
                        <text
                            key={i}
                            x={tick.x}
                            y={height - 6}
                            textAnchor={xTicks.length === 1 ? "middle" : i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle"}
                            className="fill-gray-500"
                            fontSize="11"
                        >
                            {tick.timestamp && formatTime(tick.timestamp, duration)}
                        </text>
                    ))}

                    {/* Axes */}
                    <line x1={paddingLeft} y1={paddingTop} x2={paddingLeft} y2={paddingTop + chartHeight} className="stroke-gray-600" strokeWidth="1" />
                    <line x1={paddingLeft} y1={paddingTop + chartHeight} x2={width - paddingRight} y2={paddingTop + chartHeight} className="stroke-gray-600" strokeWidth="1" />

                    {/* Allocatable line (gray dashed) */}
                    {allocatablePoints.length > 0 && (
                        <path d={createPath(allocatablePoints)} fill="none" className="stroke-gray-500" strokeWidth="1.5" strokeDasharray="6,3" />
                    )}

                    {/* Reserved line (yellow, toggleable) */}
                    {showReserved && reservedPoints.length > 0 && (
                        <path d={createPath(reservedPoints)} fill="none" className="stroke-yellow-500" strokeWidth="1.5" strokeDasharray="4,2" />
                    )}

                    {/* Committed line (orange, toggleable) */}
                    {showCommitted && committedPoints.length > 0 && (
                        <path d={createPath(committedPoints)} fill="none" className="stroke-orange-500" strokeWidth="1.5" />
                    )}

                    {/* Memory pressure signals (memory chart only) */}
                    {showAvailable && availablePoints.length > 0 && (
                        <path d={createPath(availablePoints)} fill="none" className="stroke-emerald-500" strokeWidth="1.5" />
                    )}
                    {showKubeletAvailable && kubeletAvailablePoints.length > 0 && (
                        <path d={createPath(kubeletAvailablePoints)} fill="none" className="stroke-lime-400" strokeWidth="1.5" strokeDasharray="6,3" />
                    )}
                    {showWorkingSet && workingSetPoints.length > 0 && (
                        <path d={createPath(workingSetPoints)} fill="none" className="stroke-purple-500" strokeWidth="1.5" />
                    )}
                    {showPageCache && pageCachePoints.length > 0 && (
                        <path d={createPath(pageCachePoints)} fill="none" className="stroke-cyan-500" strokeWidth="1.5" />
                    )}
                    {showSlab && slabPoints.length > 0 && (
                        <path d={createPath(slabPoints)} fill="none" className="stroke-rose-500" strokeWidth="1.5" />
                    )}
                    {showSharedMemory && sharedMemoryPoints.length > 0 && (
                        <path d={createPath(sharedMemoryPoints)} fill="none" className="stroke-pink-500" strokeWidth="1.5" />
                    )}

                    {/* Usage area fill */}
                    <path d={areaPath} className="fill-blue-500 opacity-20" />

                    {/* Usage line (blue) */}
                    <path d={usagePath} fill="none" className={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />

                    {usagePoints.length === 1 && <circle cx={usagePoints[0].x} cy={usagePoints[0].y} r={3} className={color.replace('stroke-', 'fill-')} />}

                    {/* Event markers */}
                    {showMarkers && markerPositions.map((m: any, i: number) => {
                        const mc = MARKER_COLORS[m.severity] || MARKER_COLORS.info;
                        return (
                            <g key={i}>
                                <line x1={m.x} y1={paddingTop} x2={m.x} y2={paddingTop + chartHeight}
                                    className={mc.line} strokeWidth="1" strokeDasharray="3,3" opacity="0.7" />
                                <polygon
                                    points={`${m.x},${paddingTop - 1} ${m.x + 4},${paddingTop + 4} ${m.x},${paddingTop + 9} ${m.x - 4},${paddingTop + 4}`}
                                    className={mc.fill} opacity="0.9" />
                            </g>
                        );
                    })}

                    {cursorX != null && (
                        <line className="metric-hairline" x1={cursorX} x2={cursorX}
                            y1={paddingTop} y2={paddingTop + chartHeight} />
                    )}
                    {/* Drag selection overlay */}
                    {isDragging && dragStartIndex != null && dragEndIndex != null && usagePoints.length > 0 && (() => {
                        const x1 = usagePoints[Math.min(dragStartIndex, dragEndIndex)]?.x ?? 0;
                        const x2 = usagePoints[Math.max(dragStartIndex, dragEndIndex)]?.x ?? 0;
                        return (
                            <rect x={Math.min(x1, x2)} y={paddingTop} width={Math.abs(x2 - x1)} height={chartHeight}
                                className="fill-blue-500" opacity={0.15} />
                        );
                    })()}

                    {/* Hover indicator */}
                    {!isDragging && hoveredPoint && (
                        <>
                            <line x1={hoveredPoint.x} y1={paddingTop} x2={hoveredPoint.x} y2={paddingTop + chartHeight}
                                className="stroke-gray-400" strokeWidth="1" strokeDasharray="4,2" />
                            <circle cx={hoveredPoint.x} cy={hoveredPoint.y} r="4"
                                className="fill-blue-500" stroke="white" strokeWidth="2" />
                            {hoveredAllocatable && (
                                <circle cx={hoveredAllocatable.x} cy={hoveredAllocatable.y} r="3"
                                    className="fill-gray-500" stroke="white" strokeWidth="1.5" />
                            )}
                            {showReserved && hoveredReserved && (
                                <circle cx={hoveredReserved.x} cy={hoveredReserved.y} r="3"
                                    className="fill-yellow-500" stroke="white" strokeWidth="1.5" />
                            )}
                            {showCommitted && hoveredCommitted && (
                                <circle cx={hoveredCommitted.x} cy={hoveredCommitted.y} r="3"
                                    className="fill-orange-500" stroke="white" strokeWidth="1.5" />
                            )}
                            {showAvailable && hoveredAvailable && (
                                <circle cx={hoveredAvailable.x} cy={hoveredAvailable.y} r="3"
                                    className="fill-emerald-500" stroke="white" strokeWidth="1.5" />
                            )}
                            {showKubeletAvailable && hoveredKubeletAvailable && (
                                <circle cx={hoveredKubeletAvailable.x} cy={hoveredKubeletAvailable.y} r="3"
                                    className="fill-lime-400" stroke="white" strokeWidth="1.5" />
                            )}
                            {showWorkingSet && hoveredWorkingSet && (
                                <circle cx={hoveredWorkingSet.x} cy={hoveredWorkingSet.y} r="3"
                                    className="fill-purple-500" stroke="white" strokeWidth="1.5" />
                            )}
                            {showPageCache && hoveredPageCache && (
                                <circle cx={hoveredPageCache.x} cy={hoveredPageCache.y} r="3"
                                    className="fill-cyan-500" stroke="white" strokeWidth="1.5" />
                            )}
                            {showSlab && hoveredSlab && (
                                <circle cx={hoveredSlab.x} cy={hoveredSlab.y} r="3"
                                    className="fill-rose-500" stroke="white" strokeWidth="1.5" />
                            )}
                            {showSharedMemory && hoveredSharedMemory && (
                                <circle cx={hoveredSharedMemory.x} cy={hoveredSharedMemory.y} r="3"
                                    className="fill-pink-500" stroke="white" strokeWidth="1.5" />
                            )}
                        </>
                    )}
                </svg>

                {/* Tooltip */}
                {!isDragging && hoveredPoint && (
                    <div
                        role="tooltip" className="absolute z-10 pointer-events-none bg-surface border border-border rounded-lg shadow-lg px-3 py-2"
                        style={tooltipStyle}
                    >
                        <MetricSourceCaption />
                        <div className="text-xs text-gray-400 mb-1">
                            {utcTime(hoveredPoint.timestamp)}
                        </div>
                        <div className="text-sm font-medium text-blue-400">
                            {memoryDetails ? 'Used' : 'Usage'}: {formatValue(hoveredPoint.value)}
                        </div>
                        {hoveredAllocatable && (
                            <div className="text-xs text-gray-400">Allocatable: {formatValue(hoveredAllocatable.value)}</div>
                        )}
                        {showReserved && hoveredReserved && (
                            <div className="text-xs text-yellow-400">Reserved: {formatValue(hoveredReserved.value)}</div>
                        )}
                        {showCommitted && hoveredCommitted && (
                            <div className="text-xs text-orange-400">Committed: {formatValue(hoveredCommitted.value)}</div>
                        )}
                        {showAvailable && hoveredAvailable && (
                            <div className="text-xs text-emerald-400">OS available: {formatValue(hoveredAvailable.value)}</div>
                        )}
                        {showKubeletAvailable && hoveredKubeletAvailable && (
                            <div className="text-xs text-lime-300">Eviction available: {formatValue(hoveredKubeletAvailable.value)}</div>
                        )}
                        {showWorkingSet && hoveredWorkingSet && (
                            <div className="text-xs text-purple-400">Root working set: {formatValue(hoveredWorkingSet.value)}</div>
                        )}
                        {showPageCache && hoveredPageCache && (
                            <div className="text-xs text-cyan-400">Page cache: {formatValue(hoveredPageCache.value)}</div>
                        )}
                        {showSlab && hoveredSlab && (
                            <div className="text-xs text-rose-400">Slab: {formatValue(hoveredSlab.value)}</div>
                        )}
                        {showSharedMemory && hoveredSharedMemory && (
                            <div className="text-xs text-pink-400">Shmem/tmpfs: {formatValue(hoveredSharedMemory.value)}</div>
                        )}
                        {hoveredMarker && (
                            <div className="border-t border-border mt-1 pt-1">
                                <div className={`text-xs font-medium ${MARKER_COLORS[hoveredMarker.severity]?.text || 'text-gray-400'}`}>
                                    {hoveredMarker.reason}
                                </div>
                                <div className="text-[10px] text-gray-500 max-w-[200px] truncate">{hoveredMarker.message}</div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
});

function NodeResourceChart(props: React.ComponentProps<typeof NodeResourceChartBody>) {
    const data = useMemo(() => Object.fromEntries(Object.entries(props.data || {})
        .flatMap(([key, value]) => Array.isArray(value) ? [[key, orderedSamples(value)] as const] : [])), [props.data]);
    if (!data?.usage?.length) {
        return (
            <div className="relative">
                <div className="text-sm font-medium text-gray-300 mb-2">{props.label}</div>
                <div className="h-56 flex items-center justify-center text-gray-500 text-sm bg-background rounded border border-border">
                    No data available
                </div>
            </div>
        );
    }
    return <NodeResourceChartBody {...props} data={data} />;
}

const DURATIONS = [
    { value: '1h', label: '1h' },
    { value: '6h', label: '6h' },
    { value: '24h', label: '24h' },
    { value: '7d', label: '7d' },
    { value: '30d', label: '30d' },
    { value: 'all', label: 'All' },
];

export default function NodeMetricsTab({ nodeName, uid, isStale }: { nodeName: string; uid?: string; isStale: boolean }) {
    const [duration, setDuration] = useState('1h');
    const [eventMarkers, setEventMarkers] = useState<EventMarker[]>([]);
    const [zoomRange, setZoomRange] = useState<{ startMs: number; endMs: number } | null>(null);

    // Fetch event markers
    useEffect(() => {
        if (!nodeName || isStale) return;
        let active = true;
        setEventMarkers([]);
        GetMetricsEventMarkers('', nodeName, 'node', duration)
            .then((m: EventMarker[]) => { if (active) setEventMarkers(m || []); })
            .catch(() => {});
        return () => { active = false; };
    }, [nodeName, duration, isStale]);

    const { source, detecting, historyError, loading, error, data: metricsData } =
        useMetricHistory('node', { name: nodeName }, duration, zoomRange, isStale);

    const overlays = useMemo(() => [metricsData?.cpu, metricsData?.memory].flatMap(resource =>
        Object.entries(resource || {}).flatMap(([key, value]) =>
            key !== 'usage' && Array.isArray(value) ? [value] : [])), [metricsData]);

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
        if (value < 0.01) return `${(value * 1000).toFixed(0)}m`;
        return `${value.toFixed(2)} cores`;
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
            {/* Controls */}
            <div className="flex items-center gap-4 px-4 py-3 border-b border-border shrink-0">
                <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1 bg-surface-light rounded-md p-0.5">
                        {DURATIONS.map((d: any) => (
                            <button
                                key={d.value}
                                onClick={() => handleDurationChange(d.value)}
                                className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                                    duration === d.value && !zoomRange ? 'bg-primary text-white' : 'text-gray-400 hover:text-white'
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
                <div className="ml-auto text-xs text-gray-500">
                    <span title={source}>{source}</span>
                </div>
            </div>

            {/* Content */}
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
                        <MetricPair kind="Node" overlays={overlays} name={nodeName} uid={uid} cpu={metricsData.cpu?.usage} memory={metricsData.memory?.usage}
                            formatCPU={formatCPU} formatMemory={formatBytes} markers={filteredMarkers}>
                            <NodeResourceChart data={metricsData.cpu} color="stroke-blue-500" label="CPU" formatValue={formatCPU} duration={effectiveDuration} markers={filteredMarkers} onZoomSelect={handleZoomSelect} />
                            <NodeResourceChart data={metricsData.memory} color="stroke-blue-500" label="Memory" formatValue={formatBytes} duration={effectiveDuration} markers={filteredMarkers} onZoomSelect={handleZoomSelect} />
                        </MetricPair>
                        <div className="metric-supplement">
                            <CountChart label="Pods" data={metricsData.pods?.running} capacity={metricsData.pods?.capacity}
                                duration={effectiveDuration} onZoomSelect={handleZoomSelect} />
                            <NetworkChart data={metricsData.network} duration={effectiveDuration} onZoomSelect={handleZoomSelect} />
                        </div>
                    </div>
                )}
            </div>
        </div>
    </MetricSourceContext.Provider>;
}

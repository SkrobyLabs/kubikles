import { MetricSourceCaption } from '~/components/shared/metrics/MetricSourceContext';
import React, { useMemo, useState } from 'react';
import { orderedSamples } from './aligned';
import { useHistoryPlot } from './useHistoryPlot';
import { utcTime } from '~/components/layout/Evidence';
import { formatChartTime as formatTime } from '~/utils/formatting';

// Shared single-series usage chart with optional request/limit reference lines,
// event markers, hover tooltip, and drag-to-zoom. Used by the pod, namespace, and
// controller metrics tabs. Node metrics use a distinct multi-series chart.

export interface EventMarker {
    timestamp: number;
    reason: string;
    severity: string; // "error" | "warning" | "info"
    message: string;
    kind: string;
}

export const MARKER_COLORS: Record<string, { line: string; fill: string; text: string }> = {
    error: { line: 'stroke-red-500', fill: 'fill-red-500', text: 'text-red-400' },
    warning: { line: 'stroke-amber-500', fill: 'fill-amber-500', text: 'text-amber-400' },
    info: { line: 'stroke-gray-500', fill: 'fill-gray-500', text: 'text-gray-400' },
};

const MetricsChartBody = React.memo(({ data, color, label, formatValue, duration, request, limit, markers, onZoomSelect, defaultLinesVisible = true }: { data: any; color: string; label: string; formatValue: (value: number) => string; duration: string; request?: any; limit?: any; markers?: EventMarker[]; onZoomSelect?: (startMs: number, endMs: number) => void; defaultLinesVisible?: boolean }) => {
    const [showRequest, setShowRequest] = useState(defaultLinesVisible);
    const [showLimit, setShowLimit] = useState(defaultLinesVisible);
    const [showMarkers, setShowMarkers] = useState(true);
    const {
        containerRef, width, height, paddingLeft, paddingRight, paddingTop, chartHeight,
        x, xTicks, cursorX, markerPositions, nearby, isDragging, dragStartIndex, dragEndIndex, hoveredIndex,
        tooltipStyle, handleMouseMove, handleMouseDown, handleMouseUp, handleMouseLeave,
    } = useHistoryPlot(data, markers, onZoomSelect);
    const hoveredMarker = showMarkers ? nearby : undefined;

    // Memoize all expensive chart calculations
    const chartData = useMemo(() => {

        // An exceeded request or limit must stay visible below the usage line.
        const bounds = data.map((d: any) => d.value);
        if (showLimit && limit != null) bounds.push(limit);
        if (showRequest && request != null) bounds.push(request);
        const max = Math.max(...bounds) || 1;
        const min = Math.min(...bounds);

        const range = max - min || 1;
        const yMin = Math.max(0, min - range * 0.05);
        const yMax = max + range * 0.05;
        const yRange = yMax - yMin || 1;

        // Generate points for the line
        const points = data.map((d: any) => {
            const position = x(d.timestamp);
            const y = paddingTop + chartHeight - ((d.value - yMin) / yRange) * chartHeight;
            return { x: position, y, value: d.value, timestamp: d.timestamp };
        });

        const linePath = points.map((p: any, i: number) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
        const areaPath = `${linePath} L ${points[points.length - 1].x} ${paddingTop + chartHeight} L ${points[0].x} ${paddingTop + chartHeight} Z`;

        // Y axis ticks (5 ticks)
        const yTicks = Array.from({ length: 5 }, (_, i) => {
            const value = yMin + (yRange * i) / 4;
            const y = paddingTop + chartHeight - (i / 4) * chartHeight;
            return { value, y };
        });

        // Y positions for request/limit lines
        const getYPos = (value: any) => {
            if (value == null || value < yMin || value > yMax) return null;
            return paddingTop + chartHeight - ((value - yMin) / yRange) * chartHeight;
        };

        return {
            points,
            linePath,
            areaPath,
            yTicks,
            currentValue: data[data.length - 1].value,
            requestY: getYPos(request),
            limitY: getYPos(limit),
        };
    }, [data, showRequest, showLimit, request, limit, chartHeight, paddingTop, x]);

    const { points, linePath, areaPath, yTicks, currentValue, requestY, limitY } = chartData;
    const hoveredPoint = hoveredIndex !== null ? points[hoveredIndex] : null;

    return (
        <div className="relative">
            <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-3">
                    <span className="text-sm font-medium text-gray-300">{label}</span>
                    {/* Legend - clickable to toggle */}
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                        {request != null && (
                            <button
                                aria-pressed={showRequest}
                                onClick={() => setShowRequest(!showRequest)}
                                className={`flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors hover:bg-white/10`}
                                title={showRequest ? 'Hide request line' : 'Show request line'}
                            >
                                <span className={`w-3 h-0.5 ${showRequest ? 'bg-orange-500' : 'bg-gray-500'}`}></span>
                                <span className={showRequest ? 'text-orange-400' : 'text-gray-500'}>Request</span>
                            </button>
                        )}
                        {limit != null && (
                            <button
                                aria-pressed={showLimit}
                                onClick={() => setShowLimit(!showLimit)}
                                className={`flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors hover:bg-white/10`}
                                title={showLimit ? 'Hide limit line' : 'Show limit line'}
                            >
                                <span className={`w-3 h-0.5 ${showLimit ? 'bg-red-500' : 'bg-gray-500'}`}></span>
                                <span className={showLimit ? 'text-red-400' : 'text-gray-500'}>Limit</span>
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
                <span className="text-sm text-gray-400">
                    Current: <span className={`font-medium ${color.replace('stroke-', 'text-')}`}>
                        {formatValue(currentValue)}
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
                                y={tick.y + 3}
                                textAnchor="end"
                                className="fill-gray-500"
                                fontSize="9"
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
                            y={height - 8}
                            textAnchor={xTicks.length === 1 ? "middle" : i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle"}
                            className="fill-gray-500"
                            fontSize="9"
                        >
                            {formatTime(tick.timestamp, duration)}
                        </text>
                    ))}

                    {/* Y axis line */}
                    <line
                        x1={paddingLeft}
                        y1={paddingTop}
                        x2={paddingLeft}
                        y2={paddingTop + chartHeight}
                        className="stroke-gray-600"
                        strokeWidth="1"
                    />

                    {/* X axis line */}
                    <line
                        x1={paddingLeft}
                        y1={paddingTop + chartHeight}
                        x2={width - paddingRight}
                        y2={paddingTop + chartHeight}
                        className="stroke-gray-600"
                        strokeWidth="1"
                    />

                    {/* Request line (orange) */}
                    {showRequest && requestY != null && (
                        <line
                            x1={paddingLeft}
                            y1={requestY}
                            x2={width - paddingRight}
                            y2={requestY}
                            className="stroke-orange-500"
                            strokeWidth="1.5"
                            strokeDasharray="6,3"
                        />
                    )}

                    {/* Limit line (red) */}
                    {showLimit && limitY != null && (
                        <line
                            x1={paddingLeft}
                            y1={limitY}
                            x2={width - paddingRight}
                            y2={limitY}
                            className="stroke-red-500"
                            strokeWidth="1.5"
                            strokeDasharray="6,3"
                        />
                    )}

                    {/* Area fill */}
                    <path
                        d={areaPath}
                        className={`${color.replace('stroke-', 'fill-')} opacity-20`}
                    />

                    {/* Line */}
                    <path
                        d={linePath}
                        fill="none"
                        className={color}
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />

                    {points.length === 1 && <circle cx={points[0].x} cy={points[0].y} r={3} className={color.replace('stroke-', 'fill-')} />}

                    {/* Event markers */}
                    {showMarkers && markerPositions.map((m: any, i: number) => {
                        const mc = MARKER_COLORS[m.severity] || MARKER_COLORS.info;
                        return (
                            <g key={i}>
                                <line
                                    x1={m.x} y1={paddingTop} x2={m.x} y2={paddingTop + chartHeight}
                                    className={mc.line} strokeWidth="1" strokeDasharray="3,3" opacity="0.7"
                                />
                                <polygon
                                    points={`${m.x},${paddingTop - 1} ${m.x + 4},${paddingTop + 4} ${m.x},${paddingTop + 9} ${m.x - 4},${paddingTop + 4}`}
                                    className={mc.fill} opacity="0.9"
                                />
                            </g>
                        );
                    })}

                    {cursorX != null && (
                        <line className="metric-hairline" x1={cursorX} x2={cursorX}
                            y1={paddingTop} y2={paddingTop + chartHeight} />
                    )}
                    {/* Drag selection overlay */}
                    {isDragging && dragStartIndex != null && dragEndIndex != null && points.length > 0 && (() => {
                        const x1 = points[Math.min(dragStartIndex, dragEndIndex)]?.x ?? 0;
                        const x2 = points[Math.max(dragStartIndex, dragEndIndex)]?.x ?? 0;
                        return (
                            <rect x={Math.min(x1, x2)} y={paddingTop} width={Math.abs(x2 - x1)} height={chartHeight}
                                className="fill-blue-500" opacity={0.15} />
                        );
                    })()}

                    {/* Hover indicator */}
                    {!isDragging && hoveredPoint && (
                        <>
                            <line
                                x1={hoveredPoint.x}
                                y1={paddingTop}
                                x2={hoveredPoint.x}
                                y2={paddingTop + chartHeight}
                                className="stroke-gray-400"
                                strokeWidth="1"
                                strokeDasharray="4,2"
                            />
                            <circle
                                cx={hoveredPoint.x}
                                cy={hoveredPoint.y}
                                r="4"
                                className={`${color.replace('stroke-', 'fill-')}`}
                                stroke="white"
                                strokeWidth="2"
                            />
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
                        <div className={`text-sm font-medium ${color.replace('stroke-', 'text-')}`}>
                            {formatValue(hoveredPoint.value)}
                        </div>
                        {showRequest && request != null && (
                            <div className="text-xs text-orange-400">
                                Request: {formatValue(request)}
                            </div>
                        )}
                        {showLimit && limit != null && (
                            <div className="text-xs text-red-400">
                                Limit: {formatValue(limit)}
                            </div>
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

export function MetricsChart(props: React.ComponentProps<typeof MetricsChartBody>) {
    const data = useMemo(() => orderedSamples(props.data), [props.data]);
    if (!data?.length) {
        return (
            <div className="h-56 flex items-center justify-center text-gray-500 text-sm bg-background rounded border border-border">
                No data available
            </div>
        );
    }
    return <MetricsChartBody {...props} data={data} />;
}

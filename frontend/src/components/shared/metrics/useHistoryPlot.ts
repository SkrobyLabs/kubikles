import { createContext, useContext, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { closestReading, timeScale, type Sample, type TimeExtent } from './aligned';
import type { EventMarker } from './MetricsChart';

export const HistoryAxis = createContext<(TimeExtent & { selected?: number }) | undefined>(undefined);

const paddingLeft = 70;
const paddingRight = 16;
const paddingTop = 15;
const paddingBottom = 25;

/** Shared geometry and hit testing for single-series and multi-series history.
 * The containing chart guarantees at least one ordered observation. */
export function useHistoryPlot(series: Sample[], markers?: EventMarker[], onZoomSelect?: (start: number, end: number) => void) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [{ width, height }, setSize] = useState({ width: 480, height: 180 });
    const [mousePos, setMousePos] = useState<{x: number; y: number} | null>(null);
    const [drag, setDrag] = useState<{ first: number; last: number } | null>(null);
    const pair = useContext(HistoryAxis);
    const start = pair?.start ?? series[0].timestamp;
    const end = pair?.end ?? series[series.length - 1].timestamp;
    const chartWidth = width - paddingLeft - paddingRight;
    const chartHeight = height - paddingTop - paddingBottom;
    const { x, timeAt, ticks: xTicks } = useMemo(() => timeScale({ start, end }, paddingLeft, chartWidth), [start, end, chartWidth]);
    const markerPositions = useMemo(() => (markers ?? [])
        .filter(m => m.timestamp >= start && m.timestamp <= end)
        .map(m => ({ ...m, x: x(m.timestamp) })), [markers, start, end, x]);

    useEffect(() => {
        const chart = containerRef.current;
        if (!chart) return;
        const observer = new ResizeObserver(([entry]) => {
            const { width, height } = entry.contentRect;
            if (width > 0 && height > 0) setSize({ width: Math.max(235, width), height });
        });
        observer.observe(chart);
        return () => observer.disconnect();
    }, []);

    const hoveredIndex = mousePos ? closestReading(series, timeAt(mousePos.x)) : null;
    const nearby = mousePos ? markerPositions.find(marker => Math.abs(marker.x - mousePos.x) <= 7) : undefined;
    function position(e: MouseEvent<HTMLDivElement>) {
        // Both client coordinates and the bounding box include application zoom.
        const rect = e.currentTarget.getBoundingClientRect();
        const x = (e.clientX - rect.left) * width / rect.width;
        const y = (e.clientY - rect.top) * height / rect.height;
        return x >= paddingLeft && x <= width - paddingRight && y >= paddingTop && y <= height - paddingBottom
            ? { x, y } : null;
    }
    function handleMouseMove(event: MouseEvent<HTMLDivElement>) {
        const pos = position(event);
        if (drag) {
            if (pos) setDrag({ first: drag.first, last: closestReading(series, timeAt(pos.x)) });
            return;
        }
        setMousePos(pos);
    }
    function handleMouseDown(event: MouseEvent<HTMLDivElement>) {
        if (!onZoomSelect || event.button !== 0) return;
        const pos = position(event);
        if (!pos) return;
        const index = closestReading(series, timeAt(pos.x));
        setMousePos(null);
        setDrag({ first: index, last: index });
    }
    function handleMouseUp() {
        setDrag(null);
        if (!drag || !onZoomSelect) return;
        const first = Math.min(drag.first, drag.last);
        const last = Math.max(drag.first, drag.last);
        if (last - first >= 2 && series[last]) onZoomSelect(series[first].timestamp, series[last].timestamp);
    }
    function handleMouseLeave() {
        setMousePos(null);
        setDrag(null);
    }
    const tooltipWidth = Math.min(234, width - 8);
    const tooltipStyle = {
        width: tooltipWidth,
        left: mousePos && mousePos.x > width / 2 ? Math.max(4, mousePos.x - tooltipWidth - 10)
            : Math.min(width - tooltipWidth - 4, (mousePos?.x ?? 0) + 10),
        top: 5,
    };
    return {
        containerRef, width, height, paddingLeft, paddingRight, paddingTop, paddingBottom, chartWidth, chartHeight,
        x, xTicks, cursorX: pair?.selected == null ? undefined : x(pair.selected), markerPositions, nearby,
        isDragging: !!drag, dragStartIndex: drag?.first, dragEndIndex: drag?.last,
        hoveredIndex, tooltipStyle, handleMouseMove, handleMouseDown, handleMouseUp, handleMouseLeave,
    };
}

import React, { useMemo, useState } from 'react';
import { utcTime } from '~/components/layout/Evidence';
import { formatBytes, formatChartTime } from '~/utils/formatting';
import { orderedSamples, type Sample } from './aligned';
import { MetricSourceCaption } from './MetricSourceContext';
import { useHistoryPlot } from './useHistoryPlot';
import './metricPair.css';

type RangeProps = { duration: string; onZoomSelect?: (start: number, end: number) => void };
type Signal = {
    label: string;
    samples?: Sample[] | null;
    style: 'running' | 'capacity' | 'restarts' | 'receive' | 'transmit' | 'dropped';
    dashed?: boolean;
};
type PlotProps = RangeProps & {
    label: string;
    signals: Signal[];
    format: (value: number) => string;
    discrete?: boolean;
    unit?: 'bytes' | 'packets';
    children?: React.ReactNode;
};

function align(signals: Signal[]) {
    const times = new Map<number, Sample>();
    let max = 0;
    const lines = signals.map(signal => {
        const values = new Map<number, number>();
        const points = orderedSamples(signal.samples);
        for (const point of points) {
            times.set(point.timestamp, point);
            values.set(point.timestamp, point.value);
            max = Math.max(max, point.value);
        }
        return { ...signal, points, values };
    });
    const timeline = Array.from(times.values()).sort((a, b) => a.timestamp - b.timestamp);
    return { lines, timeline, max };
}

function SupplementalChart({ signals, label, unit, children, ...props }: PlotProps) {
    const series = useMemo(() => align(signals), [signals]);
    return <section className="metric-extra" aria-label={`${label} history`}>
        <header><h4>{label}</h4>{children}</header>
        {series.timeline.length
            ? <Plot key={unit} label={label} {...props} {...series} />
            : <p className="inspection-message">No data available</p>}
    </section>;
}

/** A missing series or a gap must stay distinguishable from a sampled zero.
 * Hover, keyboard and current values all refer to the same timestamp. */
function Plot({ label, format, lines, timeline, max, duration, onZoomSelect, discrete }:
    Omit<PlotProps, 'signals' | 'children'> & ReturnType<typeof align>) {
    const {
        width, height, paddingLeft, paddingTop, paddingRight, chartHeight, containerRef, x, xTicks, hoveredIndex,
        dragStartIndex, dragEndIndex, handleMouseDown, handleMouseMove, handleMouseLeave, handleMouseUp,
    } = useHistoryPlot(timeline, undefined, onZoomSelect);
    const [selected, select] = useState<number>();
    const last = timeline.length - 1;
    const index = Math.min(selected ?? hoveredIndex ?? last, last);
    const at = timeline[index].timestamp;
    const current = lines.map(line => {
        const value = line.values.get(at);
        return { ...line, reading: value == null ? '—' : format(value) };
    });
    const yMax = max === 0 ? 1 : discrete ? Math.ceil(max) : max * 1.05;
    const y = (value: number) => paddingTop + chartHeight * (1 - value / yMax);
    const yTicks = max === 0 ? [0] : discrete && yMax < 4 ? [0, yMax] : [0, discrete ? Math.round(yMax / 2) : yMax / 2, yMax];
    const trace = useMemo(() => lines.map(line => ({
        ...line,
        path: line.points.map((p, i) => `${i ? 'L' : 'M'} ${x(p.timestamp)} ${y(p.value)}`).join(' '),
    })), [lines, x, yMax, paddingTop, chartHeight]);
    const start = timeline[dragStartIndex ?? -1];
    const end = timeline[dragEndIndex ?? -1];
    const visible = selected != null || hoveredIndex != null;
    return <>
        <div className="metric-extra-readings">
            {current.map(line => <span key={line.label} title={line.reading === '—' ? 'No sample at this time' : undefined}>
                <i data-signal={line.style} data-dashed={line.dashed} />{line.label} <b>{line.reading}</b>
            </span>)}
        </div>
        <div className="metric-graph" ref={containerRef} tabIndex={0} role="slider"
            aria-label={`${label} sample`} aria-valuemin={0} aria-valuemax={last} aria-valuenow={index}
            aria-valuetext={[utcTime(at), ...current.map(line => `${line.label} ${line.reading}`)].join(' · ')}
            onFocus={() => select(index)} onBlur={() => select(undefined)}
            onKeyDown={event => {
                const change = { ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1,
                    Home: 0, End: last }[event.key];
                if (change == null) return;
                event.preventDefault();
                event.stopPropagation();
                select(Math.min(last, Math.max(0, change)));
            }}
            onMouseMove={event => { select(undefined); handleMouseMove(event); }}
            onMouseLeave={handleMouseLeave} onMouseDown={handleMouseDown} onMouseUp={handleMouseUp}>
            <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
                {yTicks.map(value => <g key={value}>
                    <line x1={paddingLeft} x2={width - paddingRight} y1={y(value)} y2={y(value)}
                        stroke="var(--color-border)" strokeDasharray={value === 0 ? undefined : '2 2'} />
                    <text x={paddingLeft - 6} y={y(value) + 3} textAnchor="end">{format(value)}</text>
                </g>)}
                {xTicks.map((tick, i) => <text key={tick.timestamp} x={tick.x} y={height - 8}
                    textAnchor={xTicks.length === 1 ? 'middle' : !i ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}>
                    {formatChartTime(tick.timestamp, duration)}
                </text>)}
                {trace.map(line => <g key={line.label} data-signal={line.style}>
                    <path d={line.path} stroke="currentColor" strokeWidth="1.8" strokeDasharray={line.dashed ? '5 3' : undefined}
                        fill="none" strokeLinejoin="round" />
                    {line.points.length === 1 && <circle cx={x(line.points[0].timestamp)} cy={y(line.points[0].value)} r={3} fill="currentColor" />}
                    {visible && line.values.has(at) && <circle cx={x(at)} cy={y(line.values.get(at)!)} r={3} fill="currentColor" />}
                </g>)}
                {start && end && <rect x={x(Math.min(start.timestamp, end.timestamp))} y={paddingTop}
                    width={Math.abs(x(end.timestamp) - x(start.timestamp))} height={chartHeight} fill="var(--color-primary)" opacity={.16} />}
                {visible && !start && <line className="metric-hairline" x1={x(at)} x2={x(at)} y1={paddingTop} y2={y(0)} />}
            </svg>
        </div>
        <footer>
            <time dateTime={new Date(at).toISOString()}>{utcTime(at)}</time>
            <MetricSourceCaption />
        </footer>
    </>;
}

type Traffic = {
    receiveBytes?: Sample[] | null; transmitBytes?: Sample[] | null;
    receivePackets?: Sample[] | null; transmitPackets?: Sample[] | null;
    receiveDropped?: Sample[] | null; transmitDropped?: Sample[] | null;
};

function packetRate(value: number) {
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M/s`;
    if (value >= 1000) return `${(value / 1000).toFixed(1)}K/s`;
    return `${value > 0 && value < .01 ? '<0.01' : +value.toFixed(2)}/s`;
}
const byteRate = (value: number) => value > 0 && value < 1
    ? `${value < .01 ? '<0.01' : value.toFixed(2)} B/s` : `${formatBytes(value)}/s`;
const count = (n: number) => String(Math.round(n));

export function NetworkChart({ data, ...props }: RangeProps & { data?: Traffic | null }) {
    const [preferPackets, setPackets] = useState(false);
    const hasBytes = !!(data?.receiveBytes?.length || data?.transmitBytes?.length);
    const hasPackets = !!(data?.receivePackets?.length || data?.transmitPackets?.length ||
        data?.receiveDropped?.length || data?.transmitDropped?.length);
    const packets = hasPackets && (preferPackets || !hasBytes);
    const signals = useMemo(() => {
        const lines: Signal[] = [
            { label: 'RX', style: 'receive', samples: packets ? data?.receivePackets : data?.receiveBytes },
            { label: 'TX', style: 'transmit', samples: packets ? data?.transmitPackets : data?.transmitBytes },
        ];
        if (packets && data?.receiveDropped?.length)
            lines.push({ label: 'RX dropped', style: 'dropped', samples: data.receiveDropped });
        if (packets && data?.transmitDropped?.length)
            lines.push({ label: 'TX dropped', style: 'dropped', samples: data.transmitDropped, dashed: true });
        return lines;
    }, [data, packets]);
    return <SupplementalChart label="Network" unit={packets ? 'packets' : 'bytes'} signals={signals} format={packets ? packetRate : byteRate} {...props}>
        <div role="group" aria-label="Network units" className="workspace-segment">
            <button disabled={!hasBytes} aria-pressed={!packets} onClick={() => setPackets(false)}>Bytes</button>
            <button disabled={!hasPackets} aria-pressed={packets} onClick={() => setPackets(true)}>Packets</button>
        </div>
    </SupplementalChart>;
}

export function CountChart({ label, data, capacity, kind = 'running', ...props }: RangeProps & {
    label: string; data?: Sample[] | null; capacity?: Sample[] | null; kind?: 'running' | 'restarts';
}) {
    const signals = useMemo(() => {
        const items: Signal[] = [{ label: capacity?.length ? 'Running' : label,
            style: kind, samples: data }];
        if (capacity?.length) items.push({ label: 'Capacity', style: 'capacity', samples: capacity, dashed: true });
        return items;
    }, [data, capacity, label, kind]);
    return <SupplementalChart label={label} signals={signals} format={count} discrete {...props} />;
}

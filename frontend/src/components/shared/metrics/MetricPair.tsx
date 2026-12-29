import React, { useContext, useEffect, useMemo, useState } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';
import { PinObservation, useEvidence, utcTime } from '~/components/layout/Evidence';
import { MetricSourceContext } from './MetricSourceContext';
import { alignedReadings, closestReading, timeExtent, type Sample } from './aligned';
import { HistoryAxis } from './useHistoryPlot';
import type { EventMarker } from './MetricsChart';
import './metricPair.css';

type Lens = 'Both' | 'CPU' | 'Memory';

interface Props {
    cpu?: Sample[] | null;
    memory?: Sample[] | null;
    markers?: EventMarker[];
    overlays?: Sample[][];
    name: string;
    kind: string;
    uid?: string;
    namespace?: string;
    container?: string;
    memoryLabel?: string;
    formatCPU: (n: number) => string;
    formatMemory: (n: number) => string;
    children: React.ReactNode;
}

// A common time cursor for the two historical charts. Keep full series data
// available for drag-to-zoom, provider-specific guides and event tooltips.
export default function MetricPair({ cpu, memory, name, kind, uid, namespace, container,
    formatCPU, formatMemory, children, markers, overlays, memoryLabel = 'Memory' }: Props) {
    const { currentContext } = useK8s();
    const source = useContext(MetricSourceContext);
    const { reference } = useEvidence();
    const [lens, setLens] = useState<Lens>('Both');
    const [cursor, setCursor] = useState<number | null>(null);
    const readings = useMemo(() => alignedReadings(cpu, memory), [cpu, memory]);
    const extent = useMemo(() => timeExtent(readings, overlays), [readings, overlays]);
    const anchor = reference?.context === currentContext ? reference.at : null;
    useEffect(() => { setCursor(anchor); }, [anchor, name, namespace, container]);
    const index = cursor === null ? readings.length - 1 : closestReading(readings, cursor);
    const reading = readings[index];
    const outside = cursor !== null && reading && (cursor < readings[0].timestamp || cursor > readings[readings.length - 1].timestamp);
    const left = reading?.cpu != null ? formatCPU(reading.cpu) : 'No sample';
    const right = reading?.memory != null ? formatMemory(reading.memory) : 'No sample';
    const at = reading?.timestamp;
    const selected = cursor === null ? undefined : at;
    const axis = useMemo(() => extent && ({ ...extent, selected }), [extent, selected]);
    const body = `CPU  ${left}\n${memoryLabel}  ${right}`;
    const charts = React.Children.toArray(children);
    const move = (n: number) => setCursor(readings[n]?.timestamp ?? null);
    return <section className="metric-pair" aria-label={`${name} CPU and memory history`}>
        <div className="metric-lens">
            <div className="workspace-segment" role="group" aria-label="Visible metrics">
                {(['Both', 'CPU', 'Memory'] as const).map(option =>
                    <button key={option} type="button" aria-pressed={lens === option} onClick={() => setLens(option)}>{option}</button>)}
            </div>
            {reading && <>
                <span className="metric-current">CPU <b>{left}</b></span>
                <span className="metric-current">{memoryLabel} <b>{right}</b></span>
                <PinObservation value={{ context: currentContext, namespace, name, kind, uid, container,
                    source: source || 'Metrics history', at, text: body }} />
            </>}
        </div>
        {reading && <div className="metric-scrub">
            <button aria-label="Previous sample" disabled={index === 0} onClick={() => move(index - 1)}><ChevronLeftIcon /></button>
            <input type="range" min="0" max={readings.length - 1} value={index}
                aria-label="Sample time" aria-valuetext={`${utcTime(at)} · ${left} · ${right}`}
                onChange={e => move(Number(e.target.value))} />
            <button aria-label="Next sample" disabled={index === readings.length - 1} onClick={() => move(index + 1)}><ChevronRightIcon /></button>
            <time dateTime={new Date(at).toISOString()}>{utcTime(at)}</time>
            {cursor !== null && <button onClick={() => setCursor(null)}>Latest</button>}
        </div>}
        {outside && <p className="text-xs text-amber-400">Reference outside this range. Showing the closest available sample.</p>}
        {cursor !== null && reading && !outside && cursor !== at && <p className="text-xs text-gray-400">
            Nearest sample to {utcTime(cursor)} · {Math.round(Math.abs(at - cursor) / 1000)} s apart
        </p>}
        {!!markers?.length && <details className="metric-event-list">
            <summary>{markers.length} events in range</summary>
            {markers.map((m, i) => <button type="button" key={i} title={m.message} disabled={!readings.length}
                onClick={() => setCursor(m.timestamp)}>{utcTime(m.timestamp)} · {m.reason}</button>)}
        </details>}
        <HistoryAxis.Provider value={axis}>
            <div className="metric-grid" data-lens={lens}>
                {charts.map((chart, i) => (
                    <div className="metric-plot" key={i} hidden={i ? lens === 'CPU' : lens === 'Memory'}>
                        {chart}
                    </div>
                ))}
            </div>
        </HistoryAxis.Provider>
    </section>;
}

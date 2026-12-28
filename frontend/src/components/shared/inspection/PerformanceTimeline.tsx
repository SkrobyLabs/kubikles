import { useEffect, useState, useRef } from 'react';
import { gapBetween, type PerformanceSample } from './performanceSample';
import './performance.css';

const clock = (time: number) => new Date(time).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
const formatMiB = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MiB`;
const lines = [
    ['memory', 'Go memory', formatMiB],
    ['frameTime', 'Frame p95', (ms: number) => `${ms.toFixed(1)} ms`],
    ['watchers', 'Watches', String],
] as const;
const counts = [
    ['ports', 'Active port forwards'], ['configs', 'Configured forwards'], ['ingress', 'Ingress forwards'],
    ['streams', 'Followed logs'], ['shells', 'Retained shells'], ['logs', 'Retained log tabs'],
] as const;

type Props = {
    history: PerformanceSample[];
    pause: () => void;
    paused: boolean;
};

export default function PerformanceTimeline({ history, pause, paused }: Props) {
    const [seconds, setSeconds] = useState(90);
    const [span, setSpan] = useState<[number, number] | null>(null);
    const dragFrom = useRef<number | null>(null);
    useEffect(() => { if (!paused) setSpan(null); }, [paused]);
    const latest = history[history.length - 1];
    if (!latest) return null;
    const samples = history.filter(s => s.time >= latest.time - seconds * 1000);
    const last = samples.length - 1;
    const [start, end] = paused && span && span[1] <= last ? span : [0, last];
    const a = samples[start];
    const b = samples[end];
    const delta = latest.time - samples[0].time;
    const x = (s: PerformanceSample) => delta ? (s.time - samples[0].time) / delta * 1000 : 1000;
    const index = (event: React.PointerEvent<SVGSVGElement>) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const target = (event.clientX - rect.left) * 1000 / rect.width;
        return samples.reduce((best, s, i) => Math.abs(x(s) - target) < Math.abs(x(samples[best]) - target) ? i : best, 0);
    };
    const rows = samples.slice(start, end + 1);
    const gaps = rows.some((s, i) => i > 0 && gapBetween(rows[i - 1], s));
    const select = (i: number, j: number) => {
        pause();
        setSpan([Math.min(i, j), Math.max(i, j)]);
    };
    return <section className="performance-history inspection-card" aria-label="App sample history">
        <div className="inspection-line">
            <h3>Client activity</h3>
            <span>{rows.length} {rows.length === 1 ? 'sample' : 'samples'} · {((b.time - a.time) / 1000).toFixed(1)} s</span>
            <div className="workspace-segment">
                {[30, 90, 300].map(size => <button key={size} aria-pressed={seconds === size}
                    onClick={() => { setSeconds(size); setSpan(null); }}>{size === 300 ? '5 min' : `${size} s`}</button>)}
            </div>
        </div>
        <div className="performance-traces">
            <div>{lines.map(([key, title, display]) => <div key={key}>
                {title}<strong>{b[key] === null ? '—' : display(b[key])}</strong>
            </div>)}</div>
            <svg viewBox="0 0 1000 150" preserveAspectRatio="none" role="img" aria-label="Go memory, frame spacing and active watches by time"
                onPointerDown={e => {
                    if (!e.isPrimary || e.button !== 0) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    dragFrom.current = index(e);
                    select(dragFrom.current, dragFrom.current);
                }}
                onPointerMove={e => {
                    if (dragFrom.current !== null && e.currentTarget.hasPointerCapture(e.pointerId)) select(dragFrom.current, index(e));
                }}
                onLostPointerCapture={() => { dragFrom.current = null; }}>
                <rect x={x(a)} y={0} width={x(b) - x(a)} height={150} fill="var(--color-primary)" opacity=".08"/>
                {lines.map(([key], lane) => {
                    const max = Math.max(1, ...samples.map(s => s[key] ?? 0));
                    const y = (v: number) => lane * 50 + 45 - v / max * 40;
                    const path = samples.map((sample, i) => {
                        if (sample[key] === null) return '';
                        const move = i === 0 || samples[i - 1][key] === null || gapBetween(samples[i - 1], sample);
                        return `${move ? 'M' : 'L'}${x(sample).toFixed(2)} ${y(sample[key]).toFixed(2)}`;
                    }).join('');
                    return <g key={key} className={key}>
                        <path d={`M0 ${lane * 50 + 49}H1000`} stroke="var(--color-border)"/>
                        <path d={path} stroke="currentColor" fill="none" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
                        {[a, b].map((sample, i) => sample[key] !== null &&
                            <circle key={i} cx={x(sample)} cy={y(sample[key])} r="3.5" fill="currentColor" />)}
                    </g>;
                })}
                {[a, b].map((sample, i) => <path key={i} d={`M${x(sample)} 0v150`}
                    stroke="var(--color-primary)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />)}
            </svg>
        </div>
        <div className="performance-range">
            {(['From', 'To'] as const).map((label, i) => {
                const cursor = i ? end : start;
                return <label key={label}>{label} {clock(samples[cursor].time)}
                    <input type="range" min={0} max={last} disabled={!last} value={cursor} aria-label={label + ' sample'}
                        aria-valuetext={new Date(samples[cursor].time).toISOString()} onChange={e => {
                            const v = e.target.valueAsNumber;
                            if (i) select(Math.min(start, v), v);
                            else select(v, Math.max(v, end));
                        }} />
                </label>;
            })}
            {paused && <button className="inspection-link" onClick={() => setSpan(null)}>Full interval</button>}
        </div>
        <p className="performance-hint">{gaps && <span className="inspection-warning">Sampling gap. </span>}
            Drag across a chart or move a slider to pause and compare. Labels show the end sample.
            {b.limit > 0 && ` Soft limit ${formatMiB(b.limit)}.`}</p>
        <div className="inspection-table">
            <table aria-label="Compare selected samples">
                <thead><tr><th>Metric</th><th>From</th><th>To</th><th>Peak</th></tr></thead>
                <tbody>{[...lines, ...counts].map(([key, name, display = String]) => {
                    const values = rows.map(sample => sample[key]).filter((v): v is number => v !== null);
                    return <tr key={key}>
                        <td>{name}</td><td>{a[key] === null ? '—' : display(a[key])}</td>
                        <td>{b[key] === null ? '—' : display(b[key])}</td><td>{values.length ? display(Math.max(...values)) : '—'}</td>
                    </tr>;
                })}</tbody>
            </table>
        </div>
        <p className="performance-hint">Go memory is runtime Sys less heap released to the OS. Frame p95 is the 95th percentile
            of visible animation frame intervals in this window per sample. Tab counts include retained tabs in this window.
            Dashes indicate unavailable data. Peaks use observed samples only.</p>
    </section>;
}

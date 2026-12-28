import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { ChevronRightIcon, PauseIcon, PlayIcon, TrashIcon } from '@heroicons/react/24/outline';
import { useDebug, DEBUG_SOURCE, type DebugLogEntry } from '~/context';
import { clearFilter, filterDebug, localDateTime, severities, severity, type DebugFilter } from '~/utils/debugEntry';
import DebugExport from './inspection/DebugExport';
import './inspection/debug.css';

type Marker = (point: 'from' | 'to', entry: DebugLogEntry) => void;

const LogRow = memo(function LogRow({ entry, pause, mark }: { entry: DebugLogEntry; pause: () => void; mark: Marker }) {
    const [expanded, setExpanded] = useState(false);
    const level = severity(entry);
    const origin = entry.source === DEBUG_SOURCE.BACKEND ? 'Backend' : 'Frontend';
    return <div className="debug-entry">
        <button aria-expanded={expanded} onClick={() => { if (!expanded) pause(); setExpanded(!expanded); }}>
            <ChevronRightIcon aria-hidden />
            <time dateTime={entry.timestamp} title={entry.timestamp}>{localDateTime(entry.timestamp).slice(11)}</time>
            <span className="debug-origin" title={origin}>{entry.source.toUpperCase()}</span>
            <span className="debug-category">{entry.category}</span>
            <span className="debug-level" data-level={level.label}
                title={level.inferred ? 'Estimated from the message or error field' : level.label}>
                {level.label === 'Unspecified' ? '—' : level.label}{level.inferred && '*'}
            </span>
            <span className="debug-message">{entry.message}</span>
        </button>
        {expanded && <div className="debug-details">
            <div className="inspection-line">
                {origin} · {entry.timestamp} · Session {entry.session}
                <button className="inspection-link" onClick={() => mark('from', entry)}>Start here</button>
                <button className="inspection-link" onClick={() => mark('to', entry)}>End here</button>
            </div>
            <pre>{entry.details == null ? 'No structured details' : JSON.stringify(entry.details, null, 2)}</pre>
        </div>}
    </div>;
});

const batchSize = 150;

export default function DebugLogViewer() {
    const { logs, clearLogs, isDebugMode, toggleDebugMode, captureUntil, captureError } = useDebug();
    const list = useRef<HTMLDivElement>(null);
    const [snapshot, setSnapshot] = useState<DebugLogEntry[] | null>(null);
    const [review, setReview] = useState<{ matching: DebugLogEntry[]; buffer: DebugLogEntry[] } | null>(null);
    const [confirm, setConfirm] = useState(false);
    const [times, setTimes] = useState(false);
    const [count, setCount] = useState(batchSize);
    const [filter, setFilter] = useState(clearFilter);
    const entries = snapshot ?? logs;
    const latest = useRef(entries);
    latest.current = entries;
    const matching = useMemo(() => filterDebug(entries, filter), [entries, filter]);
    const categories = Array.from(new Set([...entries.map(entry => entry.category), filter.category].filter(Boolean))).sort();
    const sessions = Array.from(new Set([...entries.map(entry => String(entry.session)), filter.session].filter(Boolean)));
    const unseen = Math.max(0, (logs[0]?.id ?? 0) - (snapshot?.[0]?.id ?? 0));
    const wrongOrder = !!filter.from && !!filter.to && Date.parse(filter.from) > Date.parse(filter.to);
    const pause = useCallback(() => setSnapshot(latest.current), []);

    const update = useCallback((patch: Partial<DebugFilter>) => {
        setFilter(prev => ({ ...prev, ...patch }));
        setCount(batchSize);
        if (list.current) list.current.scrollTop = 0;
    }, []);

    const mark = useCallback<Marker>((point, entry) => {
        pause();
        setTimes(true);
        update({ [point]: localDateTime(entry.timestamp) });
    }, [pause, update]);

    const follow = () => {
        if (list.current) list.current.scrollTop = 0;
        setSnapshot(null);
        setCount(batchSize);
    };

    return <div className="debug-view">
        <div className="workspace-page-head">
            <h1>Debug logs</h1>
            <button onClick={toggleDebugMode}>{isDebugMode ? 'Stop capture' : 'Start capture'}</button>
            <button onClick={snapshot ? follow : pause}>{snapshot
                ? <><PlayIcon/>Resume{unseen ? ` (+${unseen})` : ''}</> : <><PauseIcon/>Pause view</>}</button>
            <button onClick={() => setReview({ matching, buffer: logs })} disabled={!entries.length && !logs.length}>Review export</button>
            <button aria-label="Clear buffer" title="Clear buffer" disabled={!logs.length && !snapshot?.length}
                onClick={() => setConfirm(true)}><TrashIcon/></button>
        </div>
        {confirm && <div role="alert" className="inspection-message warning inspection-line">
            Discard all buffered entries, including hidden rows and the paused snapshot?
            <button className="inspection-link" onClick={() => setConfirm(false)}>Cancel</button>
            <button className="workspace-control" onClick={() => {
                clearLogs(); update(clearFilter); follow(); setConfirm(false);
            }}>Clear all logs</button>
        </div>}
        <div className="debug-controls">
            <input aria-label="Search debug logs" className="workspace-filter" type="search" value={filter.query}
                placeholder="Search messages and details" onChange={e => update({ query: e.target.value })}/>
            <select aria-label="Subsystem" className="workspace-control" value={filter.category} onChange={e => update({ category: e.target.value })}>
                <option value="">All subsystems</option>
                {categories.map(c => <option key={c}>{c}</option>)}
            </select>
            <select aria-label="Severity" className="workspace-control" value={filter.level} onChange={e => update({ level: e.target.value })}>
                <option value="">All levels</option>
                {severities.map(level => <option key={level}>{level}</option>)}
            </select>
            <select className="workspace-control" value={filter.source} aria-label="Layer" onChange={e => update({ source: e.target.value })}>
                <option value="">Both layers</option><option value="fe">Frontend</option><option value="be">Backend</option>
            </select>
            <select className="workspace-control" value={filter.session} aria-label="Capture session" onChange={e => update({ session: e.target.value })}>
                <option value="">All sessions</option>
                {sessions.map(session => <option key={session} value={session}>Session {session}</option>)}
            </select>
            <button className="workspace-control" aria-expanded={times} aria-pressed={!!(filter.from || filter.to)}
                onClick={() => setTimes(!times)}>Time range{(filter.from || filter.to) && ' •'}</button>
            {Object.values(filter).some(Boolean) && <button className="inspection-link" onClick={() => update(clearFilter)}>Reset filters</button>}
            {times && <div className="inspection-line">
                {(['from', 'to'] as const).map(field => <label key={field}>{field === 'from' ? 'From' : 'To'} (local)
                    <input className="workspace-filter" type="datetime-local" step="0.001" value={filter[field]}
                        onChange={e => update({ [field]: e.target.value })}/></label>)}
                {wrongOrder && <span role="alert" className="inspection-warning">Start must be before the end.</span>}
            </div>}
        </div>
        <div className="debug-status">
            <span className={snapshot || !isDebugMode ? 'inspection-warning' : 'inspection-good'}>
                {snapshot ? 'Paused' : isDebugMode ? 'Following' : 'Capture stopped'}
            </span>
            {!!captureUntil && <span>Stops at {new Date(captureUntil).toLocaleTimeString()}</span>}
            {captureError && <span className="inspection-warning">Backend capture unconfirmed</span>}
            {snapshot && !isDebugMode && <span>Capture stopped</span>}
            {matching.length} of {entries.length} entries · Newest first
            <span title="Severity estimated from the error field or message">* Inferred level</span>
        </div>
        <div className="debug-buffer" ref={list} role="region" aria-label="Debug events" tabIndex={0}
            onScroll={e => { if (!snapshot && e.currentTarget.scrollTop > 10) pause(); }}>
            {!matching.length && <p>{entries.length ? 'No events match these filters.' : 'No debug events in this capture.'}</p>}
            {matching.slice(0, count).map((entry, i) => <div key={entry.id}>
                {matching[i - 1]?.session !== entry.session && <div className="debug-boundary">
                    Session {entry.session} · Started {new Date(entry.sessionStart).toLocaleString()}
                </div>}
                <LogRow entry={entry} pause={pause} mark={mark}/>
            </div>)}
            {count < matching.length && <button className="workspace-control m-2" onClick={() => {
                pause(); setCount(c => c + batchSize);
            }}>Show {Math.min(batchSize, matching.length - count)} older entries</button>}
        </div>
        {review && <DebugExport {...review} close={() => setReview(null)}/>}
    </div>;
}

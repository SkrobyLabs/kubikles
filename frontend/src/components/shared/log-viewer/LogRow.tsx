import React, { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon } from '@heroicons/react/20/solid';
import { LogLine } from './LogLine';
import { fieldLabel } from './logLayout';
import { cellText, matchLocation } from './logCells';
import { converter, normalizeAnsiCodes, stripAnsiCodes } from './logUtils';
import { matchesText, type LogEntry } from './structuredLogs';
import type { LogDisplay, LogView } from './useLogDisplay';

export function highlighted(text: string, regex?: RegExp | null) {
    if (!regex) return text;
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    let start = 0;
    const parts: React.ReactNode[] = [];
    while (parts.length < 400 && (match = regex.exec(text)) && match[0].length) {
        parts.push(text.slice(start, match.index), <mark key={match.index}>{match[0]}</mark>);
        start = match.index + match[0].length;
        if (!regex.global) break;
    }
    if (!start) return text;
    parts.push(text.slice(start));
    return parts;
}

function levelStyle(level: string) {
    switch (level.toLowerCase()) {
        case 'fatal': case 'critical': case 'error': case 'err': case 'panic': return 'text-red-400';
        case 'warn': case 'warning': return 'text-amber-400';
        case 'info': case 'information': return 'text-sky-400';
        case 'debug': case 'trace': case 'verbose': return 'text-gray-400';
        default: return '';
    }
}

/** A highlight beyond an ellipsis or line clamp is otherwise invisible. Observe only
 * matching cells, including while the user is dragging a divider. */
function MatchLink({ location, label, regex, open }: {
    location: ReturnType<typeof matchLocation>;
    label: string;
    regex: RegExp;
    open: () => void;
}) {
    const ref = useRef<HTMLButtonElement>(null);
    const [clipped, setClipped] = useState(false);
    useLayoutEffect(() => {
        if (!location.visible) return;
        const cells = ref.current?.closest('[data-log-idx]')?.querySelectorAll<HTMLElement>('[data-field]');
        const cell = Array.from(cells ?? []).find(el => el.dataset.field === location.key)?.querySelector('[data-log-content]');
        if (!cell) return;
        const measure = () => {
            const hit = cell.querySelector('mark')?.getBoundingClientRect();
            const box = cell.getBoundingClientRect();
            setClipped(!hit || hit.height === 0 || hit.bottom > box.bottom + 1 ||
                hit.left >= box.right || hit.right <= box.left);
        };
        const observer = new ResizeObserver(measure);
        observer.observe(cell);
        return () => observer.disconnect();
    }, [location.key, location.visible, regex]);
    return <button ref={ref} className="log-match" hidden={location.visible && !clipped}
        onClick={open}>Match in {label}</button>;
}

interface RowProps {
    entry: LogEntry;
    id: number;
    view: LogView;
    inspect: LogDisplay['inspect'];
    selected: boolean;
    anchor?: boolean;
    onTime?: (entry: LogEntry, id: number) => void;
    regex?: RegExp | null;
    snapshotPrefix?: React.ReactNode;
}

/** Pass stable entry and view identities to keep live appends cheap. */
export const LogRow = React.memo(function LogRow({ entry, id, view, inspect, selected, anchor, onTime, regex, snapshotPrefix }: RowProps) {
    const raw = view.mode === 'raw';
    const stacked = view.mode === 'stacked';
    const row = raw ? null : view.read(entry);
    const location = regex && row ? matchLocation(row, regex, view) : null;
    const original = !!location && !location.key;
    const matchLabel = location ? (location.key ? fieldLabel(location.key) : 'Original') : '';
    const decodedOnly = raw && regex && !matchesText(regex, stripAnsiCodes(entry.content));
    const buttonLabel = matchLabel ? `Inspect match in ${matchLabel}` : decodedOnly ? 'Inspect decoded match' : 'Inspect log entry';
    const gutter = (
        <button type="button" className={`log-inspect ${regex ? 'text-amber-400' : 'text-gray-500'}`}
            aria-expanded={selected} aria-label={buttonLabel} title={buttonLabel}
            onClick={() => inspect(entry, id, original)}>
            {selected ? <ChevronDownIcon /> : <ChevronRightIcon />}
        </button>
    );
    if (!row) {
        return (
            <LogLine entry={entry} lineId={id} showTimestamps={!snapshotPrefix && view.showTime}
                parsePrefixes={view.parsePrefixes && !entry.podName} wrapLines={view.wrap}
                isMatch={!!regex} searchRegex={regex} searchTerm={!!regex}
                selected={selected} anchor={anchor} snapshotPrefix={snapshotPrefix}
                onInspect={!snapshotPrefix && onTime && view.showTime ? () => onTime(entry, id) : undefined}
                gutter={decodedOnly ? <>{gutter}<button className="log-match" onClick={() => inspect(entry, id)}>Decoded match</button></> : gutter} />
        );
    }

    const cells = view.columns.map(({ key }) => {
        const value = row.fields.get(key);
        const text = cellText(view, row, key);
        const message = key === '@message';
        const style = value === undefined ? 'text-gray-600' : key === '@level' ? levelStyle(text)
            : key === '@time' || key === '@appTime' || key === '@source' ? 'text-gray-400' : '';
        const ansi = message && !regex && row.fields.get('@format') === 'Text' && row.payload.includes('\x1b');
        const label = fieldLabel(key);
        return (
            <div key={key} data-field={key} className={`log-cell ${message ? 'log-message' : ''} ${style}`}
                title={value === undefined ? `${label} is absent` : value}>
                {stacked && !message && <span className="log-label">{label}</span>}
                {message && location && regex && <MatchLink label={matchLabel} location={location}
                    regex={regex} open={() => inspect(entry, id, original)} />}
                {key === '@time' && onTime && entry.timestamp && Number.isFinite(Date.parse(entry.timestamp)) ? (
                    <button type="button" className="inspection-link" data-log-content=""
                        aria-label={`Inspect log line at ${entry.timestamp}`} aria-pressed={selected}
                        title="Pause and inspect line" onClick={() => onTime(entry, id)}>
                        {highlighted(text, regex)}
                    </button>
                ) : ansi ? (
                    <span data-log-content="" dangerouslySetInnerHTML={{ __html: converter.toHtml(normalizeAnsiCodes(row.payload)) }} />
                ) : (
                    <span data-log-content="" dir={key === '@source' ? 'rtl' : undefined}>
                        {value === undefined ? text : key === '@source'
                            ? <bdi dir="ltr">{highlighted(text, regex)}</bdi> : highlighted(text, regex)}
                    </span>
                )}
            </div>
        );
    });
    return (
        <div data-log-idx={id} data-focused={selected || undefined} data-marker={anchor || undefined}
            data-match={!!regex || undefined} className={`log-row ${stacked ? 'log-stacked' : 'log-grid'} ${view.wrap ? 'log-wrap' : ''} ${
            selected ? 'bg-primary/20' : regex ? 'bg-yellow-500/10' : 'hover:bg-surface-light'}`}>
            {gutter}
            {stacked ? <div className="log-stack-fields">{cells}</div> : cells}
        </div>
    );
});

import { parseLogPrefix, stripAnsiCodes } from './logUtils';
import { matchesText, type LogEntry, type LogRecord } from './structuredLogs';
import type { LogView } from './useLogDisplay';

export function cellText(view: LogView, row: LogRecord, key: string): string {
    const value = row.fields.get(key);
    if (value === undefined) return '—';
    if (value === '') return '""';
    if (key === '@source') return view.sample.sources.get(value) ?? value;
    if (key === '@time' || key === '@appTime') {
        const time = /^\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d)(?:\.(\d+))?Z$/.exec(value);
        if (time) return time[1] + '.' + (time[2] ?? '').slice(0, 3).padEnd(3, '0');
    }
    if (value.length > 20 && (/(?:^|[._-])id$/i.test(key) || /(?:Id|ID)$/.test(key)) && !/\s/.test(value)) {
        return value.slice(0, 8) + '…' + value.slice(-6);
    }
    return value;
}

/** Keep the DOM and virtualized copy order identical, including in the narrow layout. */
export function rowCells(view: LogView, entry: LogEntry): string[] {
    if (view.mode === 'raw') {
        const prefix = view.parsePrefixes && !entry.podName ? parseLogPrefix(entry.content) : null;
        return [stripAnsiCodes(prefix?.rest ?? entry.content)];
    }
    const row = view.read(entry);
    return view.columns.map(({ key }) => cellText(view, row, key));
}

/** Locate a hit in a visible, abbreviated or hidden field. The fallback is Original. */
export function matchLocation(row: LogRecord, regex: RegExp, view: LogView) {
    let hidden: string | undefined;
    for (const [key, value] of row.fields) {
        if (key === '@time' || key === '@format') continue;
        if ((key === '@pod' || key === '@container') && !row.prefix?.includes(value)) continue;
        const match = matchesText(regex, value);
        if (match && view.columns.some(c => c.key === key) && matchesText(regex, cellText(view, row, key))) {
            return { key, visible: true };
        }
        if (match || (!key.startsWith('@') && matchesText(regex, key))) hidden ??= key;
    }
    return { key: hidden, visible: false };
}

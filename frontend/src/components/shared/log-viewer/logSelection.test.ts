import { describe, expect, it } from 'vitest';
import { cellText, matchLocation, rowCells } from './logCells';
import { orderedRange, selectionText } from './logSelection';
import { createLogReader, sampleLogs } from './structuredLogs';
import type { LogView } from './useLogDisplay';

const read = createLogReader({ allPods: true });
const entries = [
    { content: '[shop] {"level":"info","msg":"A\\u002BB","source":"Acme.Jobs","id":"001"}' },
    { content: '[payments] {"level":"warn","msg":"redacted by filter"}' },
    { content: '[shop] {"level":"error","msg":"bad","source":"Acme.Orders","id":"002"}' },
];
const columns = ['@level', '@message', 'id'].map(key => ({ key }));
const view: LogView = {
    mode: 'columns', read, sample: sampleLogs(entries, entries.length, read), columns, visible: columns,
    parsePrefixes: true, wrap: true, showTime: false,
};
const rows = {
    displayCount: 3,
    getRow(index: number) {
        return index === 1 ? { isSkipIndicator: true } : { entry: entries[index], originalIndex: 1000 + index };
    },
};

describe('log cells and selection', () => {
    it('copies only displayed cells and rows in either drag direction', () => {
        const start = { id: 1000, cell: 1, offset: 1 };
        const end = { id: 1002, cell: 1, offset: 2 };
        expect(selectionText(view, rows, orderedRange(start, end)!)).toBe('+B\t001\nerror\tba');
        expect(selectionText(view, rows, orderedRange(end, start)!)).toBe('+B\t001\nerror\tba');
        expect(selectionText(view, rows, orderedRange(start, { ...start, cell: 2, offset: 1 })!)).toBe('+B\t0');
        expect(selectionText(view, rows, orderedRange(start, { ...start, offset: 2 })!)).toBe('+');
        expect(orderedRange(end, end)).toBeNull();
    });

    it('keeps raw selections free of ANSI colors and actual transport prefixes only', () => {
        const raw = { ...view, mode: 'raw' as const };
        const entry = { content: '[pod/container]   \x1b[34mtext\x1b[0m' };
        expect(rowCells(raw, entry)).toEqual(['  text']);
        expect(rowCells({ ...raw, parsePrefixes: false }, entry)).toEqual(['[pod/container]   text']);
        expect(rowCells(raw, { ...entry, podName: 'pod' })).toEqual(['[pod/container]   text']);
        expect(rowCells(raw, entries[0])[0]).toContain('A\\u002BB');
    });

    it('uses compact UTC timestamps and IDs without losing the precise value in Details', () => {
        const id = '0123456789abcdef0123456789abcdef';
        const record = read({ timestamp: '2026-01-01T01:02:03.123456789Z',
            content: JSON.stringify({ timestamp: '2026-01-01T03:02:03.1Z', trace_id: id, source: 'Acme.Orders' }) });
        expect(cellText(view, record, '@time')).toBe('01:02:03.123');
        expect(cellText(view, record, '@appTime')).toBe('03:02:03.100');
        expect(cellText(view, record, '@source')).toBe('…Orders');
        expect(cellText(view, record, 'trace_id')).toBe('01234567…abcdef');
        expect(record.fields.get('trace_id')).toBe(id);
        expect(record.fields.get('@time')).toBe('2026-01-01T01:02:03.123456789Z');
    });

    it('distinguishes absent, empty, null, false and zero', () => {
        const record = read({ content: '{"x":"","y":null,"z":false,"a":0}' });
        expect(['missing', 'x', 'y', 'z', 'a'].map(key => cellText(view, record, key))).toEqual(['—', '""', 'null', 'false', '0']);
    });

    it('points at visible decoded fields, hidden matches, and original-only tokens', () => {
        const row = read(entries[0]);
        expect(matchLocation(row, /A\+B/g, view)).toEqual({ key: '@message', visible: true });
        expect(matchLocation(row, /Acme/g, view)).toEqual({ key: '@source', visible: false });
        expect(matchLocation(row, /\\u002B/g, view)).toEqual({ key: undefined, visible: false });
    });
});

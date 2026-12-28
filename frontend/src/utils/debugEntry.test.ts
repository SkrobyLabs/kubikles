import { expect, it } from 'vitest';
import type { DebugLogEntry } from '~/context/DebugContext';
import { clearFilter, debugExport, filterDebug, localDateTime, severity, snapshotDetails } from './debugEntry';

const base: DebugLogEntry = { id: 9, session: 2, sessionStart: '2026-12-25T00:00:00.000Z', timestamp: '2026-12-25T00:00:01.234Z',
    message: 'Watcher reconnecting', category: 'watcher', source: 'be', details: null };

it('preserves captured details after changes, records errors and makes cycles serializable', () => {
    const event = { error: new Error('problem'), data: { code: 5 }, cycle: {} };
    event.cycle = event;
    const snapshot = snapshotDetails(event);
    event.data.code++;
    expect(snapshot).toMatchObject({ error: { name: 'Error', message: 'problem' }, data: { code: 5 }, cycle: '[circular]' });
    expect(() => JSON.stringify(snapshot)).not.toThrow();
});

it('honors explicit levels and distinguishes inferred and missing severity', () => {
    expect(severity(base)).toEqual({ label: 'Unspecified' });
    expect(severity({ ...base, details: { error: 'timeout' } })).toEqual({ label: 'Error', inferred: true });
    expect(severity({ ...base, message: 'Delete failed', details: { level: 'WARN' } })).toEqual({ label: 'Warning' });
});

it('masks nested credentials, secret manifests, messages and request URLs without modifying the raw snapshot', () => {
    const item = { ...base, message: 'https://demo:never@host/abc?id=never', details: {
        a: ['Bearer never', { value: 'never', name: 'S3_PASSWORD' }, { kind: 'Secret', data: { item: 'never' } }],
        b: { clientSecret: 'never', 'X-Api-Key': 'never', 'cookie': 'a=never, b=never', context: 'demo' },
        c: 'Cookie: first=one; token2=never', d: '-----BEGIN PRIVATE KEY-----\nnever\n-----END PRIVATE KEY-----',
    } };
    const { changed, json } = debugExport([base, item], false);
    expect(changed).toBe(1);
    expect(json).not.toContain('never');
    expect(json).toContain('demo');
    expect(JSON.parse(debugExport([item], true).json)).toEqual([item]);
});

it('filters sessions, layer and searchable details with inclusive local millisecond boundaries', () => {
    const earlier = { ...base, timestamp: '2026-12-25T00:00:01.233Z' };
    const selected = { ...base, details: { pod: 'east-7' } };
    const point = localDateTime(base.timestamp);
    const filter = { ...clearFilter, from: point, to: point, session: '2', source: 'be', category: 'watcher' };
    expect(filterDebug([earlier, base], filter)).toEqual([base]);
    expect(filterDebug([base, selected, { ...selected, session: 3 }], { ...filter, query: 'EAST' })).toEqual([selected]);
    expect(filterDebug([base], { ...filter, source: 'fe' })).toEqual([]);
});

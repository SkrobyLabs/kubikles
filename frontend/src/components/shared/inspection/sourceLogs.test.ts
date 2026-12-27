import { describe, expect, it } from 'vitest';
import { logQueries, mergeLogBatch, sourceLevel } from './sourceLogs';

describe('multi-pod sources', () => {
    it('keeps same-named pods separate and checks scope before reading', () => {
        const scopes = ['one', 'two'];
        expect(logQueries(scopes, ['one/job', 'two/job'], null)).toEqual(scopes.map(namespace => ({ namespace, labels: {}, names: ['job'] })));
        expect(logQueries(scopes, [], 'app=api,tier=db')).toEqual(scopes.map(namespace => ({ namespace, labels: { app: 'api', tier: 'db' }, names: [] })));
        expect(() => logQueries(scopes, ['other/job'], null)).toThrow();
        expect(() => logQueries(scopes, [], 'tier=db,oops')).toThrow();
    });
    it('merges overlapping batches without dropping same-time repeats', () => {
        const row = { podName: 'api', container: 'app', message: 'ready', timestamp: '2026-02-01T11:12:05.000301Z' };
        const earlier = { ...row, timestamp: '2026-02-01T11:12:05.0003Z' };
        const batch = [row, row, earlier, { ...row, sourceState: 'denied' }];
        expect(mergeLogBatch([row], batch)).toEqual([earlier, row, row]);
        expect(mergeLogBatch([earlier, row, row], batch, 2)).toEqual([row, row]);
    });
});

it('isolates explicit log levels without matching words inside the message', () => {
    expect(sourceLevel('2026-05-15T12:01:02.445Z [WARN] slow handler')).toBe('Warning');
    expect(sourceLevel('time=2026-05-15T12:01:02.445Z level=error msg="dropped"')).toBe('Error');
    expect(sourceLevel('{"level":"INFO","message":"error count is zero"}')).toBe('Info');
    expect(sourceLevel('{"severityText":"TRACE"}')).toBe('Debug');
    expect(sourceLevel('{"message":"Warning","level":"critical"}')).toBe('Error');
    expect(sourceLevel('no error level=warn')).toBe('Unspecified');
    expect(sourceLevel('{"broken":')).toBe('Unspecified');
    expect(sourceLevel('[ErrorCount] 0')).toBe('Unspecified');
});

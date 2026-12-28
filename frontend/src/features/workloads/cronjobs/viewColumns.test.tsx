import React from 'react';
import { describe, expect, it, vi } from 'vitest';

// The windowed cron job list: column builders must cover the generated schema exactly, render from
// cells only, hand actions the row identity plus the suspend flag, and keep the Next Run text
// counting down on the client.
vi.mock('~/components/shared/MenuBound', () => ({ default: () => null }));

import { schemaColumnKeys } from '~/lib/views/schema';
import { text, recordingItem } from '../../viewColumnTestSupport';
import { buildCronJobViewColumns, cronJobFromRow, liveNextRun, CRONJOB_PINNED_COLUMNS } from './viewColumns';
import { calculateNextRun, formatCountdown, nextRunOf } from './semantics';

const noop = vi.fn();
const deps = { onViewLogs: noop, onEditYaml: noop, onShowDependencies: noop, onRunNow: noop, onSuspend: noop, onDelete: noop };
const cols = buildCronJobViewColumns(deps);
const col = (k: string) => cols.find(c => c.key === k)!;
const cells = {
    name: null, namespace: null, schedule: '*/5 * * * *', suspend: 'No', lastRun: '', nextRun: '3m', age: null, activeJobs: 0,
    concurrencyPolicy: 'Allow', successfulJobsLimit: 3, failedJobsLimit: 1, image: 'nginx:1', nextRunAt: 0, imageList: 'nginx:1',
};

describe('cronjobs view columns', () => {
    it('presents every schema column exactly once plus the actions column', () => {
        const keys = cols.map(c => c.key);
        for (const k of schemaColumnKeys('cronjobs')) expect(keys.filter(x => x === k)).toHaveLength(1);
        expect(keys.filter(k => !schemaColumnKeys('cronjobs').includes(k))).toEqual(['actions']);
        for (const k of CRONJOB_PINNED_COLUMNS) expect(schemaColumnKeys('cronjobs')).toContain(k);
    });

    it('renders only from cells that the schema provides', () => {
        const allowed = new Set(schemaColumnKeys('cronjobs').map(k => `cells.${k}`));
        for (const c of cols.filter(c => c.key !== 'actions')) {
            const { item, reads } = recordingItem(cells);
            c.render(item);
            for (const r of reads) {
                if (r.startsWith('cells.')) expect(allowed.has(r), `${c.key} read ${r}`).toBe(true);
                else expect(['metadata.name', 'metadata.namespace', 'metadata.uid']).toContain(r);
            }
        }
    });

    it('shows the schedule, the suspended mark, the last run and the dashes of the legacy list', () => {
        expect(text(col('schedule').render(recordingItem({ ...cells, schedule: '' }).item))).toBe('-');
        expect(text(col('schedule').render(recordingItem(cells).item))).toBe('*/5 * * * *');
        expect((col('suspend').render(recordingItem({ ...cells, suspend: 'Yes' }).item) as any).type.name).not.toBe('span');
        expect(text(col('suspend').render(recordingItem(cells).item))).toBe('-');
        expect(text(col('lastRun').render(recordingItem(cells).item))).toBe('Never');
    });

    it('summarises images like the legacy cell', () => {
        expect(text(col('image').render(recordingItem({ ...cells, imageList: 'registry.io/team/app:v1' }).item))).toBe('app:v1');
        expect(text(col('image').render(recordingItem({ ...cells, imageList: 'a:1\nb:2' }).item))).toBe('2 images');
        expect(text(col('image').render(recordingItem({ ...cells, imageList: '' }).item))).toBe('-');
    });

    it('keeps the display-only and the optional columns hidden and the legacy ones shown', () => {
        for (const k of ['nextRunAt', 'imageList', 'activeJobs', 'concurrencyPolicy', 'successfulJobsLimit', 'failedJobsLimit', 'image']) expect(col(k).defaultHidden).toBe(true);
        for (const k of ['name', 'namespace', 'schedule', 'timeZone', 'suspend', 'lastRun', 'nextRun', 'age']) expect(col(k).defaultHidden).toBeFalsy();
    });

    it('hands the actions the identity and the suspend flag of the row, nothing else', () => {
        const onSuspend = vi.fn();
        const onDelete = vi.fn();
        const c = buildCronJobViewColumns({ ...deps, onSuspend, onDelete });
        const { item } = recordingItem({ ...cells, suspend: 'Yes' });
        const el: any = c.find(x => x.key === 'actions')!.render(item);
        expect(el.props.cronJob).toEqual({ metadata: item.metadata, spec: { suspend: true } });
        el.props.onSuspend();
        el.props.onDelete();
        expect(onSuspend).toHaveBeenCalledWith(el.props.cronJob);
        expect(onDelete).toHaveBeenCalledWith(el.props.cronJob);
        expect(cronJobFromRow({ metadata: { uid: 'u' }, cells: { suspend: 'No' } }).spec.suspend).toBe(false);
    });
});

describe('the Next Run cell', () => {
    it('is the plain text without a next run (suspended, no or invalid schedule)', () => {
        expect(text(col('nextRun').render(recordingItem({ ...cells, nextRun: 'Suspended', nextRunAt: 0 }).item))).toBe('Suspended');
    });

    it('counts down on the client from the instant of the next run', () => {
        const el: any = col('nextRun').render(recordingItem({ ...cells, nextRunAt: Date.now() + 90_000 }).item);
        expect(el.props.compute).toBeTypeOf('function');
        expect(el.props.compute().text).toMatch(/^1m$/);
    });

    it('changes exactly when the shown text changes', () => {
        const at = 1_000_000_000;
        // 90.5 s left shows "1m" and turns into "59s" once below 60 s: in 30.5 s plus a millisecond.
        expect(liveNextRun(at, 'x', at - 90_500)).toEqual({ text: '1m', nextChangeMs: 30_501 });
        // Under a minute the text changes every second.
        expect(liveNextRun(at, 'x', at - 45_250)).toEqual({ text: '45s', nextChangeMs: 251 });
        // A run that has passed shows "now" until the backend delivers the next instant.
        expect(liveNextRun(at, '4m', at + 5)).toEqual({ text: 'now', nextChangeMs: 1000 });
        expect(liveNextRun(at, '4m', at)).toEqual({ text: 'now', nextChangeMs: 1000 });
        expect(liveNextRun(0, 'Suspended')).toEqual({ text: 'Suspended', nextChangeMs: null });
    });
});

describe('the shared Next Run semantics', () => {
    const now = new Date('2025-06-01T12:00:00Z');
    it('formats the time left like the legacy list', () => {
        expect(formatCountdown(59_999)).toBe('59s');
        expect(formatCountdown(61_000)).toBe('1m');
        expect(formatCountdown(3_660_000)).toBe('1h 1m');
        expect(formatCountdown(26 * 3_600_000)).toBe('1d 2h');
    });

    it('computes the next run of a schedule, and the text of the cases without one', () => {
        expect(nextRunOf({ spec: { schedule: '15 19 * * *', timeZone: 'Asia/Bangkok' } }, now)).toEqual({ at: Date.parse('2025-06-01T12:15:00Z'), text: '15m' });
        expect(nextRunOf({ spec: { schedule: '*/5 * * * *' } }, now)).toEqual({ at: Date.parse('2025-06-01T12:05:00Z'), text: '5m' });
        expect(nextRunOf({ spec: { schedule: '0 * * * *', suspend: true } }, now)).toEqual({ at: 0, text: 'Suspended' });
        expect(nextRunOf({ spec: {} }, now)).toEqual({ at: 0, text: 'No schedule' });
        vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(nextRunOf({ spec: { schedule: 'nope' } }, now)).toEqual({ at: 0, text: 'Invalid schedule' });
        vi.restoreAllMocks();
        expect(typeof calculateNextRun({ spec: { suspend: true } })).toBe('string');
    });
});

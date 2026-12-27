import { expect, it } from 'vitest';
import { attempts, elapsed, jobRange, scheduledTimes } from './runs';

const start = '2026-01-01T12:00:00Z', end = '2026-01-01T12:04:00Z';

it('uses the specified schedule zone and keeps suspension separate from projections', () => {
    expect(scheduledTimes({ schedule: '4 19 * * *', timeZone: 'Asia/Bangkok', suspend: true }, Date.parse(start), 1)[0].getTime()).toBe(Date.parse(end));
    expect(scheduledTimes({ schedule: '4 12 * * *' }, Date.parse(start), 1)[0].getTime()).toBe(Date.parse(end));
});
it('aligns previous and current terminations with available exit evidence', () => {
    const rows = attempts([{ status: { containerStatuses: [{ name: 'worker',
        state: { terminated: { exitCode: 0 } }, lastState: { terminated: { exitCode: 137, reason: 'OOMKilled', startedAt: start, finishedAt: end } } }] } }]);
    expect(rows[0]).toMatchObject({ container: 'worker', previous: true, code: 137, failed: true });
    expect(rows[1]).toMatchObject({ previous: false, code: 0, failed: false });
    expect(elapsed(start, undefined, false, Date.now())).toBeNull();
    expect(elapsed(start, end, false, Date.now())).toBe(240000);
    expect(jobRange({ status: { startTime: start, conditions: [{ type: 'Failed', status: 'True', lastTransitionTime: end }] } }).end).toBe(end);
});

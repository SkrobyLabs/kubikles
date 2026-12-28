import { expect, it } from 'vitest';
import { type PodAlert, recordPodAlerts } from './podAlerts';

const a: PodAlert = { context: 'one', namespace: 'orders', uid: 'u', name: 'db-0', reason: 'restart', at: 1, message: 'Restarted' };
it('separates clusters and pod incarnations and keeps observed recovery during a new incident', () => {
    const ready = { ...a, at: 4, reason: 'ready' as const };
    expect(recordPodAlerts([], [ready])).toEqual([]);
    const first = recordPodAlerts([], [a, { ...a, context: 'two' }, { ...a, uid: 'replacement' }, ready]);
    expect(first.map(group => group.history.length)).toEqual([1,1,2]);
    const next = recordPodAlerts(first, [{ ...a, at: 6 }]);
    expect(first[2].count).toBe(1);
    expect(next[0].count).toBe(2);
    expect(next[0].history.map(h => h.at)).toEqual([6,4,1]);
});
it('caps multi-cluster history while counting repeats', () => {
    const alerts = recordPodAlerts([], [...Array.from({ length: 120 }, (_, i) => ({ ...a, uid: String(i) })), ...Array(24).fill(a)]);
    expect(alerts).toHaveLength(100);
    expect(alerts[0].history).toHaveLength(20);
    expect(alerts[0].count).toBe(24);
});

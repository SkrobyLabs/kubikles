import { expect, it } from 'vitest';
import { eventBounds, eventGroups } from './events';

it('distinguishes replacement objects and aggregates series without inventing event times', () => {
    const event = (uid: string) => ({ involvedObject: { kind: 'Pod', namespace: 'default', name: 'app', uid },
        type: 'Warning', metadata: { creationTimestamp: '2026-06-01T00:00:00Z' } });
    const first = '2026-06-01T12:00:00Z', last = '2026-06-01T14:00:00Z';
    const events = [{ ...event('a'), eventTime: first, series: { count: 12, lastObservedTime: last } },
        { ...event('a'), count: 2, lastTimestamp: first }, event('b')];
    const groups = eventGroups(events);
    expect(groups.map(g => g.count)).toEqual([14, 1]);
    expect(eventBounds(events[0])).toEqual({ first: Date.parse(first), last: Date.parse(last) });
    expect(eventBounds(events[1]).first).toBeUndefined();
    expect(eventBounds(events[2]).last).toBeUndefined();
});

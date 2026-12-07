import { describe, expect, it } from 'vitest';
import { LIST_FOCUS_TTL_MS, cancelListFocus, findRow, hasListFocus, requestListFocus, subscribeListFocus, takeListFocus, type FocusOutcome } from './listFocus';

describe('list focus requests', () => {
    it('goes only to the list of its view and context', () => {
        requestListFocus({ view: 'pods', context: 'prod' }, 0);
        expect(takeListFocus('pods', 'dev', 1)).toBeNull();
        expect(takeListFocus('deployments', 'prod', 1)).toBeNull();
        expect(hasListFocus('pods', 'prod', 1)).toBe(true);
        expect(takeListFocus('pods', 'prod', 1)).toMatchObject({ view: 'pods', context: 'prod' });
        expect(takeListFocus('pods', 'prod', 2)).toBeNull();
    });

    it('expires and reports the request as cancelled', () => {
        const outcomes: FocusOutcome[] = [];
        requestListFocus({ view: 'pods', context: 'c', onResult: o => outcomes.push(o) }, 0);
        expect(hasListFocus('pods', 'c', LIST_FOCUS_TTL_MS + 1)).toBe(false);
        expect(takeListFocus('pods', 'c', LIST_FOCUS_TTL_MS + 1)).toBeNull();
        expect(outcomes).toEqual([{ found: false, reason: 'cancelled' }]);
    });

    it('cancels the previous request and wakes the lists', () => {
        const outcomes: FocusOutcome[] = [];
        let woken = 0;
        const off = subscribeListFocus(() => { woken++; });
        requestListFocus({ view: 'pods', context: 'c', onResult: o => outcomes.push(o) }, 0);
        requestListFocus({ view: 'nodes', context: 'c' }, 1);
        expect(outcomes).toEqual([{ found: false, reason: 'cancelled' }]);
        expect(woken).toBe(2);
        off();
        cancelListFocus();
        expect(takeListFocus('nodes', 'c', 2)).toBeNull();
    });
});

describe('findRow', () => {
    const rows = [
        { uid: 'a', name: 'api-0', namespace: 'web' },
        { uid: 'b', name: 'api-1', namespace: 'web' },
        { uid: 'c', name: 'api-1', namespace: 'jobs' },
    ];
    const id = (r: typeof rows[number]) => r;

    it('prefers the uid, also over an earlier name match', () => {
        expect(findRow(rows, { uid: 'c', name: 'api-1', namespace: 'jobs' }, id)).toEqual({ index: 2, recreated: false });
        expect(findRow(rows, { uid: 'b', name: 'api-0', namespace: 'web' }, id)).toEqual({ index: 1, recreated: false });
    });

    it('reports a name match with another uid as recreated', () => {
        expect(findRow(rows, { uid: 'z', name: 'api-1', namespace: 'web' }, id)).toEqual({ index: 1, recreated: true });
    });

    it('matches by name without a uid, and compares the namespace', () => {
        expect(findRow(rows, { name: 'api-1', namespace: 'jobs' }, id)).toEqual({ index: 2, recreated: false });
        expect(findRow(rows, { name: 'api-1' }, id)).toBeNull();
        expect(findRow([], { name: 'x' }, id)).toBeNull();
    });
});

import { describe, it, expect, vi } from 'vitest';
import { hasCordonTargets, cordonStateOf, cordonStateOfSelection, fetchCordonedStates, UNKNOWN_CORDON_STATE, MAX_SELECTED_FOR_STATE } from './bulkCordon';

const node = (unschedulable?: boolean) => ({ spec: unschedulable === undefined ? {} : { unschedulable } });

describe('hasCordonTargets', () => {
    it('cordon needs a schedulable node, uncordon a cordoned one', () => {
        const mixed = [node(true), node(), node(false)];
        expect(hasCordonTargets(mixed, 'cordon')).toBe(true);
        expect(hasCordonTargets(mixed, 'uncordon')).toBe(true);
    });
    it('is false when every selected node is already in the target state', () => {
        expect(hasCordonTargets([node(true), node(true)], 'cordon')).toBe(false);
        expect(hasCordonTargets([node(), node(false)], 'uncordon')).toBe(false);
        expect(hasCordonTargets([], 'cordon')).toBe(false);
    });
});

describe('cordonStateOf', () => {
    it('shows each button only when a selected node qualifies', () => {
        expect(cordonStateOf([node(), node(false)])).toEqual({ hasSchedulable: true, hasCordoned: false });
        expect(cordonStateOf([node(true), node(true)])).toEqual({ hasSchedulable: false, hasCordoned: true });
        expect(cordonStateOf([node(true), node()])).toEqual({ hasSchedulable: true, hasCordoned: true });
        expect(cordonStateOf([])).toEqual({ hasSchedulable: false, hasCordoned: false });
    });
});

describe('cordonStateOfSelection', () => {
    const row = (uid: string, cordoned: boolean) => ({ metadata: { uid, name: uid }, cells: { unschedulable: cordoned ? 'true' : '' } });

    it('answers from the loaded rows at once: a single cordoned node shows Uncordon only', () => {
        const r = cordonStateOfSelection(['a'], [row('a', true), row('b', false)], new Map());
        expect(r.state).toEqual({ hasSchedulable: false, hasCordoned: true });
        expect(r.missing).toEqual([]);
        expect(cordonStateOfSelection(['b'], [row('a', true), row('b', false)], new Map()).state).toEqual({ hasSchedulable: true, hasCordoned: false });
        expect(cordonStateOfSelection(['a', 'b'], [row('a', true), row('b', false)], new Map()).state).toEqual({ hasSchedulable: true, hasCordoned: true });
    });

    it('follows a row whose own cell changed', () => {
        expect(cordonStateOfSelection(['a'], [row('a', false)], new Map()).state).toEqual({ hasSchedulable: true, hasCordoned: false });
        expect(cordonStateOfSelection(['a'], [row('a', true)], new Map()).state).toEqual({ hasSchedulable: false, hasCordoned: true });
    });

    it('shows the buttons the known rows imply while others are unknown, both only when nothing is known', () => {
        const partial = cordonStateOfSelection(['a', 'far'], [row('a', true)], new Map());
        expect(partial.state).toEqual({ hasSchedulable: false, hasCordoned: true });
        expect(partial.missing).toEqual(['far']);
        const none = cordonStateOfSelection(['far'], [row('a', true)], new Map());
        expect(none.state).toBe(UNKNOWN_CORDON_STATE);
        expect(none.missing).toEqual(['far']);
    });

    it('uses fetched states for selected rows outside the window, and the loaded row over a stale fetch', () => {
        const fetched = new Map([['far', false], ['a', false]]);
        const r = cordonStateOfSelection(['a', 'far'], [row('a', true)], fetched);
        expect(r.state).toEqual({ hasSchedulable: true, hasCordoned: true });
        expect(r.missing).toEqual([]);
    });

    it('has nothing to show for an empty selection', () => {
        expect(cordonStateOfSelection([], [row('a', true)], new Map()).state).toEqual({ hasSchedulable: false, hasCordoned: false });
    });
});

describe('fetchCordonedStates', () => {
    const ref = (uid: string) => ({ metadata: { uid, name: uid } });
    const obj = (uid: string, unschedulable?: boolean) => ({ metadata: { uid }, spec: unschedulable === undefined ? {} : { unschedulable } });

    it('reads the cordoned state of nodes outside the window from their objects', async () => {
        const view = { getObjects: vi.fn().mockResolvedValue([obj('a', true), obj('b')]) };
        const refs = [ref('a'), ref('b')];
        expect(await fetchCordonedStates(view, refs)).toEqual(new Map([['a', true], ['b', false]]));
        expect(view.getObjects).toHaveBeenCalledWith(refs);
    });

    it('fetches nothing for no refs or too many, and yields nothing when the fetch fails', async () => {
        const view = { getObjects: vi.fn().mockResolvedValue([obj('a', true)]) };
        expect((await fetchCordonedStates(view, [])).size).toBe(0);
        expect((await fetchCordonedStates(view, Array.from({ length: MAX_SELECTED_FOR_STATE + 1 }, (_, i) => ref(String(i))))).size).toBe(0);
        expect(view.getObjects).not.toHaveBeenCalled();
        expect((await fetchCordonedStates({ getObjects: () => Promise.reject(new Error('boom')) }, [ref('a')])).size).toBe(0);
    });
});

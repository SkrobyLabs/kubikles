import { describe, expect, it, vi } from 'vitest';
import { confirmedRefs } from './confirmedRefs';

const ref = (uid: string) => ({ metadata: { uid, name: uid } });

function setup(stale: string[] | Error) {
    const view = { confirmSelection: vi.fn(async () => { if (stale instanceof Error) throw stale; return stale; }) };
    const selection = { pruneByUids: vi.fn(), deselectAll: vi.fn() };
    const notify = vi.fn();
    return { view, selection, notify };
}

describe('confirmedRefs', () => {
    it('returns every row and says nothing when the view reports nothing stale', async () => {
        const { view, selection, notify } = setup([]);
        const refs = [ref('a'), ref('b')];
        expect(await confirmedRefs(view, selection, refs, notify)).toEqual(refs);
        expect(view.confirmSelection).toHaveBeenCalledWith(['a', 'b']);
        expect(selection.pruneByUids).not.toHaveBeenCalled();
        expect(notify).not.toHaveBeenCalled();
    });

    it('drops rows that left the list, prunes them and says how many were skipped', async () => {
        const { view, selection, notify } = setup(['b']);
        const kept = await confirmedRefs(view, selection, [ref('a'), ref('b'), ref('c')], notify);
        expect(kept!.map(r => r.metadata.uid)).toEqual(['a', 'c']);
        expect(selection.pruneByUids).toHaveBeenCalledWith(['b']);
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'info', title: '1 of 3 selected items are no longer in the list' }));
    });

    it('tells the user and clears the selection when every row is stale', async () => {
        const { view, selection, notify } = setup(['a', 'b']);
        expect(await confirmedRefs(view, selection, [ref('a'), ref('b')], notify)).toBeNull();
        expect(selection.deselectAll).toHaveBeenCalled();
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning', title: 'The selected items are no longer in the list' }));
    });

    it('reports an error with the reason when the selection cannot be verified', async () => {
        const { view, selection, notify } = setup(new Error('request timed out after 20000ms'));
        expect(await confirmedRefs(view, selection, [ref('a')], notify)).toBeNull();
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({
            type: 'error', title: 'Could not verify the selection; nothing was done', message: 'request timed out after 20000ms',
        }));
    });

    it('does nothing and says so when the list changed during the check', async () => {
        const { view, selection, notify } = setup([]);
        expect(await confirmedRefs(view, selection, [ref('a')], notify, () => false)).toBeNull();
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }));
    });

    it('does not ask the view about an empty selection', async () => {
        const { view, selection, notify } = setup([]);
        expect(await confirmedRefs(view, selection, [], notify)).toBeNull();
        expect(view.confirmSelection).not.toHaveBeenCalled();
    });
});

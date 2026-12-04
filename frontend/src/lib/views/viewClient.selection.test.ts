import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createViewClient, type ViewHandle } from './viewClient';
import { FakeBackend, FakeFeed, baseSpec, flush, notice } from './testSupport';

let backend: FakeBackend;
let feed: FakeFeed;
let client: ViewHandle;

function make(over: Partial<Parameters<typeof createViewClient>[0]> = {}): ViewHandle {
    client = createViewClient({ transport: backend, notices: feed, selectionDebounceMs: 100, ...over });
    return client;
}

const uids = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `r${from + i}`);

beforeEach(() => {
    vi.useFakeTimers();
    backend = new FakeBackend();
    feed = new FakeFeed();
});

afterEach(() => {
    client?.close();
    vi.useRealTimers();
});

describe('selection follows the filtered view', () => {
    it('reports every uid a filter change dropped even when the notice carries only part of them', async () => {
        backend.add(100);
        make();
        await client.open(baseSpec());
        await flush();
        const stale: string[] = [];
        client.onSelectionStale(u => stale.push(...u));
        client.setSelection(uids(0, 100));
        await vi.advanceTimersByTimeAsync(150);

        // The search narrows the list to ten rows; the backend notice names at most 64 uids.
        backend.visible = new Set(uids(0, 10));
        client.update({ search: 'narrow' });
        await flush();
        feed.emit(notice({ version: backend.version, selectionStale: uids(10, 74) }));
        await vi.advanceTimersByTimeAsync(300);

        expect(new Set(stale)).toEqual(new Set(uids(10, 100)));
    });

    it('re-checks the selection after a patch that changes membership, without waiting for a notice', async () => {
        backend.add(20);
        make();
        await client.open(baseSpec());
        await flush();
        const stale: string[] = [];
        client.onSelectionStale(u => stale.push(...u));
        client.setSelection(['r1', 'r15']);
        await vi.advanceTimersByTimeAsync(150);
        backend.selectionCalls.length = 0;

        backend.onUpdate = () => { backend.visible = new Set(['r1']); };
        client.update({ columnFilters: [{ column: 'name', type: 'regex', value: 'r1$' } as never] });
        await vi.advanceTimersByTimeAsync(300);

        expect(backend.selectionCalls.length).toBeGreaterThan(0);
        expect(stale).toEqual(['r15']);
    });

    it('does not re-check the selection for a patch that cannot change membership', async () => {
        backend.add(5);
        make();
        await client.open(baseSpec());
        await flush();
        client.setSelection(['r1']);
        await vi.advanceTimersByTimeAsync(150);
        backend.selectionCalls.length = 0;
        client.update({ sort: { key: 'name', dir: 'desc' } });
        await vi.advanceTimersByTimeAsync(300);
        expect(backend.selectionCalls).toHaveLength(0);
    });

    it('forgets stale uids so a later re-send does not bring them back', async () => {
        backend.add(5);
        make();
        await client.open(baseSpec());
        await flush();
        client.setSelection(['r1', 'r2']);
        await vi.advanceTimersByTimeAsync(150);
        feed.emit(notice({ version: backend.version, selectionStale: ['r2'] }));
        await vi.advanceTimersByTimeAsync(300);
        expect(backend.selectionCalls[backend.selectionCalls.length - 1]).toEqual(['r1']);
    });
});

describe('confirmSelection (the snapshot a bulk action acts on)', () => {
    it('returns the uids that are not in the current filtered view', async () => {
        backend.add(10);
        make();
        await client.open(baseSpec());
        await flush();
        backend.visible = new Set(['r1', 'r2']);
        const stale = await client.confirmSelection(['r1', 'r2', 'r7']);
        expect(stale).toEqual(['r7']);
    });

    it('waits for a patch in flight so it answers for the filter the user sees', async () => {
        backend.add(10);
        make();
        await client.open(baseSpec());
        await flush();
        backend.visible = new Set(uids(0, 10));
        backend.onUpdate = () => { backend.visible = new Set(['r1']); };
        backend.holdUpdates();
        client.update({ search: 'r1' });
        await flush();
        const pending = client.confirmSelection(['r1', 'r5']);
        await flush();
        backend.releaseUpdates();
        await flush();
        expect(await pending).toEqual(['r5']);
        expect(backend.selectionCalls[backend.selectionCalls.length - 1]).toEqual(['r1', 'r5']);
    });

    it('also reports the uids to the stale listeners so the selection prunes itself', async () => {
        backend.add(5);
        make();
        await client.open(baseSpec());
        await flush();
        const seen: string[][] = [];
        client.onSelectionStale(u => seen.push(u));
        backend.visible = new Set(['r1']);
        await client.confirmSelection(['r1', 'r3']);
        expect(seen).toEqual([['r3']]);
    });

    it('rejects while the view is not open instead of answering for an unknown list', async () => {
        make();
        await expect(client.confirmSelection(['r1'])).rejects.toThrow();
    });
});

describe('select all while the query changes', () => {
    it('answers with the list of the query that is current when the answer arrives', async () => {
        backend.add(10);
        make();
        await client.open(baseSpec());
        await flush();
        backend.holdRefs();
        const all = client.selectAllRefs();
        await flush();
        // The user types a search while the refs request is out; the old answer lists ten rows.
        backend.onUpdate = () => { backend.visible = new Set(['r1', 'r2']); };
        client.update({ search: 'r1' });
        await flush();
        backend.releaseRefs();
        await flush();
        await vi.advanceTimersByTimeAsync(50);
        const refs = await all;
        expect(refs.map(r => r.uid)).toEqual(['r1', 'r2']);
    });

    it('is not answered from before a pending patch has reached the backend', async () => {
        backend.add(10);
        make();
        await client.open(baseSpec());
        await flush();
        backend.onUpdate = () => { backend.visible = new Set(['r3']); };
        backend.holdUpdates();
        client.update({ search: 'r3' });
        await flush();
        const all = client.selectAllRefs();
        await flush();
        backend.releaseUpdates();
        await flush();
        expect((await all).map(r => r.uid)).toEqual(['r3']);
    });
});

describe('confirmSelection keeps the backend selection whole', () => {
    it('sends the full client selection even when asked about a subset, and prunes the rest it learns about', async () => {
        backend.add(10);
        make();
        await client.open(baseSpec());
        await flush();
        const stale: string[] = [];
        client.onSelectionStale(u => stale.push(...u));
        client.setSelection(['r1', 'r2', 'r3']);
        await vi.advanceTimersByTimeAsync(150);
        backend.visible = new Set(['r1']);
        const answer = await client.confirmSelection(['r1', 'r2']);
        expect(backend.selectionCalls[backend.selectionCalls.length - 1].sort()).toEqual(['r1', 'r2', 'r3']);
        expect(answer).toEqual(['r2']);
        // r3 was not asked about but is gone too: it is reported so the selection prunes it.
        expect(new Set(stale)).toEqual(new Set(['r2', 'r3']));
    });

    it('includes asked uids the client has not synced yet', async () => {
        backend.add(5);
        make();
        await client.open(baseSpec());
        await flush();
        await client.confirmSelection(['r4']);
        expect(backend.selectionCalls[backend.selectionCalls.length - 1]).toEqual(['r4']);
    });

    it('rejects when the backend does not answer in time', async () => {
        backend.add(5);
        make({ requestTimeoutMs: 1000 });
        await client.open(baseSpec());
        await flush();
        backend.hangSelection = 1;
        const result = client.confirmSelection(['r1']).then(() => 'ok', (e: Error) => e.message);
        await vi.advanceTimersByTimeAsync(1500);
        expect(await result).toMatch(/timed out/);
    });

    it('rejects when a pending patch never reaches the backend within the deadline', async () => {
        backend.add(5);
        make({ requestTimeoutMs: 1000 });
        await client.open(baseSpec());
        await flush();
        backend.holdUpdates();
        client.update({ search: 'x' });
        await flush();
        const result = client.confirmSelection(['r1']).then(() => 'ok', (e: Error) => e.message);
        await vi.advanceTimersByTimeAsync(1500);
        expect(await result).toMatch(/timed out/);
        backend.releaseUpdates();
    });
});

describe('a query change the backend did not accept', () => {
    it('makes select-all and confirmSelection reject until the change is synced, then retries it', async () => {
        backend.add(10);
        make();
        await client.open(baseSpec());
        await flush();
        backend.failUpdates = 1;
        backend.onUpdate = () => { backend.visible = new Set(['r1']); };
        client.update({ search: 'r1' });
        await flush();
        await expect(client.selectAllRefs()).rejects.toThrow();
        await expect(client.confirmSelection(['r1'])).rejects.toThrow();

        await vi.advanceTimersByTimeAsync(5000);
        await flush();
        expect(backend.updateCalls).toHaveLength(2);
        expect((await client.selectAllRefs()).map(r => r.uid)).toEqual(['r1']);
    });

    it('keeps the newest value of a field changed again while the retry waits', async () => {
        backend.add(3);
        make();
        await client.open(baseSpec());
        await flush();
        backend.failUpdates = 1;
        client.update({ search: 'a' });
        await flush();
        client.update({ search: 'ab' });
        await vi.advanceTimersByTimeAsync(5000);
        expect(backend.updateCalls[backend.updateCalls.length - 1].patch).toMatchObject({ search: 'ab' });
    });
});

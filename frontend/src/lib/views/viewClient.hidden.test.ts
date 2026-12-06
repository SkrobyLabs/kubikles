import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createViewClient, type ViewHandle } from './viewClient';
import { ViewGoneError } from './protocol';
import { FakeBackend, FakeFeed, baseSpec, flush, notice } from './testSupport';

let backend: FakeBackend;
let feed: FakeFeed;
let client: ViewHandle;
let hidden = false;

function make(over: Partial<Parameters<typeof createViewClient>[0]> = {}): ViewHandle {
    client = createViewClient({ transport: backend, notices: feed, isHidden: () => hidden, selectionDebounceMs: 50, ...over });
    return client;
}

beforeEach(() => {
    vi.useFakeTimers();
    backend = new FakeBackend();
    feed = new FakeFeed();
    hidden = false;
});

afterEach(() => {
    client?.close();
    vi.useRealTimers();
});

describe('a view that was hidden for a long time', () => {
    it('catches up on changes whose notices were dropped when it is shown again', async () => {
        backend.add(5);
        make();
        client.setRange(0, 10);
        await client.open(baseSpec());
        await flush();
        expect(client.getSnapshot().filtered).toBe(5);

        hidden = true;
        client.setActive(false);
        backend.add(7);
        backend.touch('r2');
        await vi.advanceTimersByTimeAsync(120_000);

        hidden = false;
        client.setActive(true);
        await flush();
        expect(client.getSnapshot().filtered).toBe(12);
        expect(client.rowAt(11)?.metadata.name).toBe('r11');
    });

    it('re-opens a view whose lease idled out on the backend and shows the rows of the new one', async () => {
        backend.add(5);
        make();
        client.setRange(0, 10);
        await client.open(baseSpec());
        await flush();
        client.setActive(false);

        // The backend dropped the view and the list changed meanwhile.
        backend.exists = false;
        backend.items = backend.items.filter(i => i.uid !== 'r1');
        backend.add(2, 'n');
        client.setActive(true);
        await flush();
        await vi.advanceTimersByTimeAsync(1000);

        expect(client.getSnapshot().status).toBe('open');
        expect(backend.openCalls.length).toBe(2);
        const names = client.loadedRows().map(r => r.metadata.name);
        expect(names).toEqual(['r0', 'r2', 'r3', 'r4', 'n4', 'n5'].map(n => n));
        expect(client.getSnapshot().filtered).toBe(6);
    });

    it('prunes a selection the re-opened view no longer holds', async () => {
        backend.add(5);
        make();
        client.setRange(0, 10);
        await client.open(baseSpec());
        await flush();
        const stale: string[] = [];
        client.onSelectionStale(u => stale.push(...u));
        client.setSelection(['r1', 'r3']);
        await vi.advanceTimersByTimeAsync(100);
        client.setActive(false);

        backend.exists = false;
        backend.visible = new Set(['r3', 'r4']);
        client.setActive(true);
        await flush();
        await vi.advanceTimersByTimeAsync(1000);
        expect(stale).toEqual(['r1']);
    });

    it('discovers a view the backend dropped while hidden from the keep-alive ping', async () => {
        backend.add(3);
        make({ pingMs: 1000, safetyCheckMs: 5000 });
        client.setRange(0, 10);
        await client.open(baseSpec());
        await flush();
        hidden = true;
        client.setActive(false);
        backend.exists = false;
        backend.activeError = new ViewGoneError();
        await vi.advanceTimersByTimeAsync(1500);
        backend.activeError = null;
        await vi.advanceTimersByTimeAsync(1000);
        expect(backend.openCalls.length).toBe(2);
    });
});

describe('a view closed by the backend', () => {
    it('stops showing its rows when the context changed underneath it', async () => {
        backend.add(5);
        make();
        client.setRange(0, 10);
        await client.open(baseSpec());
        await flush();
        expect(client.rowAt(0)).toBeDefined();
        feed.emit(notice({ version: backend.version, closed: 'context' }));
        const snap = client.getSnapshot();
        expect(snap.status).toBe('closed');
        expect(snap.closedReason).toBe('context');
        expect(client.rowAt(0)).toBeUndefined();
        expect(client.loadedRows()).toEqual([]);
    });

    it('shows the rows of the new context after it is re-opened', async () => {
        backend.add(3);
        make();
        client.setRange(0, 10);
        await client.open(baseSpec());
        await flush();
        feed.emit(notice({ version: backend.version, closed: 'context' }));
        backend.items = [];
        backend.add(2, 'other');
        client.reopen();
        await flush();
        expect(client.getSnapshot().status).toBe('open');
        expect(client.loadedRows().map(r => r.metadata.name)).toEqual(['other0', 'other1']);
    });
});

describe('after a reconnect of the event channel', () => {
    it('re-fetches the window, which also recovers a view that vanished with a restart', async () => {
        backend.add(4);
        make();
        client.setRange(0, 10);
        await client.open(baseSpec());
        await flush();
        backend.exists = false;
        backend.add(1, 'z');
        feed.reconnect();
        await flush();
        await vi.advanceTimersByTimeAsync(1000);
        expect(client.getSnapshot().status).toBe('open');
        expect(client.getSnapshot().filtered).toBe(5);
        expect(client.rowAt(4)?.metadata.name).toBe('z4');
    });
});

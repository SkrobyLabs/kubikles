import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BulkCaps } from '../bulk/types';
import { FakeBackend, FakeFeed, baseSpec, flush } from './testSupport';
import { createViewClient } from './viewClient';
import { ViewFactory } from './viewClientFactory';
import { backendFetch, backendServices, makeFakeWorker, type FakeWorker } from './workerTestSupport';

const COOLDOWN = 60_000;

function caps(over: Partial<BulkCaps> = {}): BulkCaps {
    return {
        enabled: true, fetch: true, streaming: false, buffered: true, workerBlob: true, workerFetch: true,
        workerScriptUrl: true, degraded: false, notes: [], probedAt: 1, userAgent: 't',
        benchMs: { bulkJson: null, bulkNdjson: null, ipc: null }, ...over,
    };
}

let backend: FakeBackend;
let feed: FakeFeed;
let workers: FakeWorker[];
let factory: ViewFactory;
let hidden: boolean;
let offline: boolean;
let hangOnCreate = false;

function makeFactory(): ViewFactory {
    return new ViewFactory({
        getCaps: async () => caps(),
        peekCaps: () => caps(),
        getSetting: () => 'auto',
        workerSupported: () => true,
        createWorker: () => {
            const w = makeFakeWorker({ fetchImpl: backendFetch(backend, []) });
            if (hangOnCreate) w.hang();
            workers.push(w);
            return w;
        },
        services: () => backendServices(backend),
        notices: () => feed,
        initInfo: () => ({ origin: 'http://app.test', base: '/_kubikles/v1', token: 'tok', streaming: false }),
        makeInline: () => createViewClient({ transport: backend, notices: feed }),
        proxy: { requestFrame: cb => setTimeout(cb, 16), cancelFrame: h => clearTimeout(h as ReturnType<typeof setTimeout>) },
        isHidden: () => hidden,
        isOffline: () => offline,
        probeCooldownMs: COOLDOWN,
        probeCooldownMaxMs: COOLDOWN * 4,
        disturbanceGraceMs: 15_000,
    });
}

async function settle(ms = 100): Promise<void> {
    await flush(8);
    await vi.advanceTimersByTimeAsync(ms);
    await flush(8);
}

async function openView(spec = baseSpec()) {
    backend.add(30);
    const h = factory.createHandle();
    h.setRange(0, 10);
    await h.open(spec);
    await settle();
    return h;
}

async function hangWorker(index: number): Promise<void> {
    workers[index].hang();
    await vi.advanceTimersByTimeAsync(9000);
    await settle(500);
}

beforeEach(() => {
    vi.useFakeTimers();
    backend = new FakeBackend();
    feed = new FakeFeed();
    workers = [];
    hidden = false;
    offline = false;
    hangOnCreate = false;
    factory = makeFactory();
});

afterEach(() => {
    factory.dispose();
    vi.useRealTimers();
});

describe('degradation is not held against the worker when the page was away', () => {
    it('keeps the level and restarts the worker when heartbeats were missed while the tab is hidden', async () => {
        const h = await openView();
        hidden = true;
        await hangWorker(0);
        const st = factory.status();
        expect(st.ceiling).toBe('W');
        expect(st.strikes).toBe(0);
        expect(st.ignoredFailures).toBe(1);
        expect(st.watchdog[0]).toMatchObject({ kind: 'ignored', mode: 'W', to: 'W' });
        expect(workers).toHaveLength(2);
        expect(h.getSnapshot().status).toBe('open');
        expect(h.rowAt(3)?.metadata.name).toBe('r3');
    });

    it('keeps the level while the network is down', async () => {
        await openView();
        offline = true;
        await hangWorker(0);
        expect(factory.status().ceiling).toBe('W');
    });

    it('forgives a failure that follows a visibility change within the grace period', async () => {
        await openView();
        factory.noteDisturbance();
        await hangWorker(0);
        expect(factory.status().ceiling).toBe('W');
        expect(factory.status().ignoredFailures).toBe(1);
    });

    it('still degrades for a failure well after the page came back', async () => {
        await openView();
        factory.noteDisturbance();
        await vi.advanceTimersByTimeAsync(30_000);
        await hangWorker(0);
        expect(factory.status().ceiling).toBe('M');
        expect(factory.status().degradedReason).toMatch(/missed heartbeats/);
    });

    it('never forgives a worker that failed to start', async () => {
        hidden = true;
        hangOnCreate = true;
        backend.add(5);
        const h = factory.createHandle();
        const opening = h.open(baseSpec());
        await vi.advanceTimersByTimeAsync(2500);
        await opening.catch(() => {});
        await settle(500);
        expect(factory.status().ceiling).toBe('I');
        expect(factory.status().degradedReason).toMatch(/no init ack/);
    });
});

describe('probing back up after a cool-down', () => {
    it('steps a degraded session back up and moves the open views to the better level', async () => {
        const h = await openView();
        await hangWorker(0);
        expect(factory.status().ceiling).toBe('M');
        const st = factory.status();
        expect(st.nextProbeAt).not.toBeNull();
        expect(st.degradedReason).toMatch(/missed heartbeats/);

        await vi.advanceTimersByTimeAsync(COOLDOWN + 1000);
        await settle(500);
        const after = factory.status();
        expect(after.ceiling).toBe('W');
        expect(after.degradedReason).toBeNull();
        expect(after.nextProbeAt).toBeNull();
        expect(after.watchdog.map(w => w.kind)).toEqual(['degrade', 'probe']);
        expect(after.level).toBe('W');
        expect(h.getSnapshot().status).toBe('open');
        expect(h.rowAt(2)?.metadata.name).toBe('r2');
    });

    it('does not move a view that already runs at the allowed level', async () => {
        const h = await openView();
        h.setSelection(['r1']);
        await hangWorker(0);
        const opens = backend.openCalls.length;
        // The view runs at M after the degradation; a probe only lifts the ceiling to W and re-opens it once.
        await vi.advanceTimersByTimeAsync(COOLDOWN + 1000);
        await settle(500);
        expect(backend.openCalls.length).toBe(opens + 1);
        await vi.advanceTimersByTimeAsync(COOLDOWN * 3);
        await settle(500);
        expect(backend.openCalls.length).toBe(opens + 1);
    });

    it('doubles the wait when the probe fails again, so a broken worker cannot flap the list', async () => {
        const h = await openView();
        await hangWorker(0);
        const first = factory.status().nextProbeAt! - Date.now();
        await vi.advanceTimersByTimeAsync(COOLDOWN + 1000);
        await settle(500);
        // The worker at W hangs again right after the probe.
        await hangWorker(workers.length - 1);
        const st = factory.status();
        expect(st.ceiling).toBe('M');
        expect(st.strikes).toBe(2);
        const second = st.nextProbeAt! - Date.now();
        expect(second).toBeGreaterThan(first * 1.5);
        expect(h.getSnapshot().status).toBe('open');
    });

    it('steps from inline through M to W one level per cool-down', async () => {
        await openView();
        await hangWorker(0);
        await hangWorker(workers.length - 1);
        expect(factory.status().ceiling).toBe('I');
        await vi.advanceTimersByTimeAsync(COOLDOWN * 2 + 1000);
        await settle(500);
        expect(factory.status().ceiling).toBe('M');
    });

    it('is cleared by a manual reset', async () => {
        await openView();
        await hangWorker(0);
        factory.resetCeiling();
        expect(factory.status().ceiling).toBe('W');
        expect(factory.status().nextProbeAt).toBeNull();
    });
});

describe('probing leaves healthy views alone until the trial succeeds', () => {
    it('does not restart open views when the trial worker does not come up, and keeps the ceiling', async () => {
        const h = await openView();
        await hangWorker(0);
        expect(factory.status().ceiling).toBe('M');
        const opens = backend.openCalls.length;
        const created = workers.length;
        hangOnCreate = true;
        await vi.advanceTimersByTimeAsync(COOLDOWN + 4000);
        await settle(500);
        const st = factory.status();
        expect(workers.length).toBe(created + 1);
        expect(workers[created].terminated).toBe(true);
        expect(st.ceiling).toBe('M');
        expect(st.failedProbes).toBe(1);
        expect(st.watchdog.map(w => w.kind)).toEqual(['degrade', 'probe-failed']);
        expect(backend.openCalls.length).toBe(opens);
        expect(h.getSnapshot().status).toBe('open');
        // New views keep opening at the level that works.
        const later = factory.createHandle();
        await later.open(baseSpec({ viewId: 'later' }));
        await settle();
        expect(factory.status().level).toBe('M');
    });

    it('moves the views once the trial worker is up', async () => {
        await openView();
        await hangWorker(0);
        const opens = backend.openCalls.length;
        await vi.advanceTimersByTimeAsync(COOLDOWN + 1000);
        await settle(500);
        expect(factory.status().ceiling).toBe('W');
        expect(backend.openCalls.length).toBe(opens + 1);
    });
});

describe('automatic probing converges', () => {
    it('stops after a few failed probes and leaves it to the manual retry', async () => {
        await openView();
        await hangWorker(0);
        hangOnCreate = true;
        for (let i = 0; i < 6; i++) {
            await vi.advanceTimersByTimeAsync(COOLDOWN * 4 + 4000);
            await settle(500);
        }
        const st = factory.status();
        expect(st.failedProbes).toBe(3);
        expect(st.probesExhausted).toBe(true);
        expect(st.nextProbeAt).toBeNull();
        const created = workers.length;
        await vi.advanceTimersByTimeAsync(COOLDOWN * 20);
        expect(workers.length).toBe(created);

        hangOnCreate = false;
        factory.retryNow();
        await settle(500);
        expect(factory.status().ceiling).toBe('W');
    });

    it('counts a level that fails again before a stable period as a failed probe', async () => {
        await openView();
        await hangWorker(0);
        for (let i = 0; i < 3; i++) {
            await vi.advanceTimersByTimeAsync(factory.status().nextProbeAt! - Date.now() + 1000);
            await settle(500);
            expect(factory.status().ceiling).toBe('W');
            await hangWorker(workers.length - 1);
        }
        expect(factory.status().probesExhausted).toBe(true);
        expect(factory.status().ceiling).toBe('M');
    });

    it('resets the probe budget after a stable period at the top level', async () => {
        await openView();
        await hangWorker(0);
        await vi.advanceTimersByTimeAsync(COOLDOWN + 1000);
        await settle(500);
        await vi.advanceTimersByTimeAsync(COOLDOWN * 2 + 1000);
        const st = factory.status();
        expect(st.strikes).toBe(0);
        expect(st.failedProbes).toBe(0);
    });
});

describe('forgiveness while the page is away is bounded', () => {
    it('forgives a couple of crashes per hidden stretch and then counts them', async () => {
        await openView();
        hidden = true;
        await hangWorker(0);
        await hangWorker(workers.length - 1);
        expect(factory.status().ceiling).toBe('W');
        expect(factory.status().ignoredFailures).toBe(2);
        await hangWorker(workers.length - 1);
        expect(factory.status().ceiling).toBe('M');
        expect(factory.status().strikes).toBe(1);
    });

    it('grants a new allowance when the page was shown and hidden again', async () => {
        await openView();
        hidden = true;
        await hangWorker(0);
        await hangWorker(workers.length - 1);
        factory.noteDisturbance();
        await hangWorker(workers.length - 1);
        expect(factory.status().ceiling).toBe('W');
        expect(factory.status().ignoredFailures).toBe(3);
    });

    it('does not probe while the page is hidden', async () => {
        await openView();
        await hangWorker(0);
        hidden = true;
        const created = workers.length;
        await vi.advanceTimersByTimeAsync(COOLDOWN * 3);
        expect(workers.length).toBe(created);
        expect(factory.status().failedProbes).toBe(0);
    });
});

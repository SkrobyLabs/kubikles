import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const feed = vi.hoisted(() => ({ reconnect: [] as Array<() => void> }));
vi.mock('./transport', () => ({
    loadViewsInfo: vi.fn(),
    getNoticeFeed: () => ({
        subscribe: () => () => {},
        onReconnect: (cb: () => void) => { feed.reconnect.push(cb); return () => {}; },
    }),
}));
vi.mock('~/context/ConfigContext', () => ({ useConfig: () => ({ getConfig: () => true }) }));

import {
    KIND_COOLDOWN_MAX_MS, KIND_COOLDOWN_MS, KIND_HEALTHY_RESET_MS, clearKindDegradation, getDegradedKinds,
    isConnectionFailure, isKindDegraded, markKindDegraded, noteKindHealthy, resetViewsInfo, subscribeAvailability,
} from './availability';

const TIMEOUT = 'request timed out after 20000ms';

beforeEach(() => {
    vi.useFakeTimers();
    feed.reconnect = [];
    resetViewsInfo();
});

afterEach(() => {
    resetViewsInfo();
    vi.useRealTimers();
});

describe('classifying failures', () => {
    it.each([
        ['request timed out after 20000ms', true],
        ['TypeError: Failed to fetch', true],
        ['websocket closed', true],
        ['forbidden: pods is forbidden', false],
        ['open failed', false],
        ['unsupported resource type', false],
    ])('%s -> connection failure %s', (reason, expected) => {
        expect(isConnectionFailure(reason)).toBe(expected);
    });
});

describe('a connection failure of a kind', () => {
    it('comes back after the cool-down instead of lasting the session', () => {
        const changed = vi.fn();
        const off = subscribeAvailability(changed);
        markKindDegraded('pods', TIMEOUT);
        expect(isKindDegraded('pods')).toBe(true);
        expect(getDegradedKinds()).toMatchObject([{ kind: 'pods', reason: TIMEOUT, strikes: 1, transient: true }]);
        changed.mockClear();
        vi.advanceTimersByTime(KIND_COOLDOWN_MS - 1);
        expect(isKindDegraded('pods')).toBe(true);
        vi.advanceTimersByTime(2);
        expect(isKindDegraded('pods')).toBe(false);
        expect(changed).toHaveBeenCalled();
        off();
    });

    it('doubles the wait for a kind that fails again, up to a cap', () => {
        markKindDegraded('pods', TIMEOUT);
        vi.advanceTimersByTime(KIND_COOLDOWN_MS + 1);
        markKindDegraded('pods', TIMEOUT);
        const info = getDegradedKinds()[0];
        expect(info.retryAt! - info.at).toBe(KIND_COOLDOWN_MS * 2);
        for (let i = 0; i < 10; i++) {
            vi.advanceTimersByTime(KIND_COOLDOWN_MAX_MS + 1);
            markKindDegraded('pods', TIMEOUT);
        }
        const capped = getDegradedKinds()[0];
        expect(capped.retryAt! - capped.at).toBe(KIND_COOLDOWN_MAX_MS);
    });

    it('is lifted when the event connection reconnects', () => {
        markKindDegraded('pods', TIMEOUT);
        feed.reconnect[0]();
        expect(isKindDegraded('pods')).toBe(false);
    });

    it('keeps its backoff across a reconnect, so a flaky link does not reset it', () => {
        markKindDegraded('pods', TIMEOUT);
        feed.reconnect[0]();
        markKindDegraded('pods', TIMEOUT);
        const info = getDegradedKinds()[0];
        expect(info.strikes).toBe(2);
        expect(info.retryAt! - info.at).toBe(KIND_COOLDOWN_MS * 2);
    });
});

describe('a failure that will not fix itself', () => {
    it('is never retried by the timer or by a reconnect, only by the explicit retry', () => {
        markKindDegraded('secrets', 'forbidden: secrets is forbidden');
        expect(getDegradedKinds()[0]).toMatchObject({ transient: false, retryAt: null });
        vi.advanceTimersByTime(KIND_COOLDOWN_MAX_MS * 4);
        feed.reconnect[0]();
        expect(isKindDegraded('secrets')).toBe(true);
        clearKindDegradation();
        expect(isKindDegraded('secrets')).toBe(false);
    });

    it('a reconnect lifts only the connection failures', () => {
        markKindDegraded('pods', TIMEOUT);
        markKindDegraded('secrets', 'forbidden');
        feed.reconnect[0]();
        expect(isKindDegraded('pods')).toBe(false);
        expect(isKindDegraded('secrets')).toBe(true);
    });
});

describe('forgetting the failure history', () => {
    it('only after the view stayed healthy for a sustained period', () => {
        markKindDegraded('pods', TIMEOUT);
        vi.advanceTimersByTime(KIND_COOLDOWN_MS + 1);
        noteKindHealthy('pods');
        vi.advanceTimersByTime(KIND_HEALTHY_RESET_MS - 1000);
        markKindDegraded('pods', TIMEOUT);
        expect(getDegradedKinds()[0].strikes).toBe(2);
    });

    it('after the period without a failure', () => {
        markKindDegraded('pods', TIMEOUT);
        vi.advanceTimersByTime(KIND_COOLDOWN_MS + 1);
        noteKindHealthy('pods');
        vi.advanceTimersByTime(KIND_HEALTHY_RESET_MS + 1000);
        markKindDegraded('pods', TIMEOUT);
        expect(getDegradedKinds()[0].strikes).toBe(1);
    });

    it('not when the view went away before the period was up', () => {
        markKindDegraded('pods', TIMEOUT);
        vi.advanceTimersByTime(KIND_COOLDOWN_MS + 1);
        const withdraw = noteKindHealthy('pods');
        vi.advanceTimersByTime(60_000);
        withdraw();
        vi.advanceTimersByTime(KIND_HEALTHY_RESET_MS * 2);
        markKindDegraded('pods', TIMEOUT);
        expect(getDegradedKinds()[0].strikes).toBe(2);
    });
});

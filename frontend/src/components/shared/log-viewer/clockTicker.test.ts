import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getClockTick, subscribeClockTick } from './clockTicker';

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-05T12:00:00Z'));
});
afterEach(() => { vi.useRealTimers(); });

describe('clock ticker', () => {
    it('shares one interval between clocks and stops it at zero listeners', () => {
        const a = vi.fn();
        const b = vi.fn();
        const stopA = subscribeClockTick(a);
        const stopB = subscribeClockTick(b);
        expect(vi.getTimerCount()).toBe(1);
        vi.advanceTimersByTime(1000);
        expect(a).toHaveBeenCalledOnce();
        expect(b).toHaveBeenCalledOnce();
        expect(getClockTick().toISOString()).toBe('2026-10-05T12:00:01.000Z');
        stopA();
        expect(vi.getTimerCount()).toBe(1);
        stopB();
        expect(vi.getTimerCount()).toBe(0);
        vi.advanceTimersByTime(3000);
        expect(a).toHaveBeenCalledOnce();
    });
    it('returns a stable snapshot without a listener and refreshes it after 1 s', () => {
        const first = getClockTick();
        expect(getClockTick()).toBe(first);
        vi.advanceTimersByTime(1000);
        const next = getClockTick();
        expect(next).not.toBe(first);
        expect(next.getTime() - first.getTime()).toBeGreaterThanOrEqual(1000);
        expect(getClockTick()).toBe(next);
    });
    it('starts a new interval after all listeners left', () => {
        subscribeClockTick(() => {})();
        expect(vi.getTimerCount()).toBe(0);
        const stop = subscribeClockTick(() => {});
        expect(vi.getTimerCount()).toBe(1);
        stop();
    });
});

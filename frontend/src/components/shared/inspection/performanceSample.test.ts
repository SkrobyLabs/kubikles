import { expect, it } from 'vitest';
import type { app } from 'wailsjs/go/models';
import { frameSampler, gapBetween, performanceSample, remember, retainedTabs } from './performanceSample';

it('counts retained sessions for the action labels and the older tab schemes, ignoring retired tabs', () => {
    expect(retainedTabs([
        { id: 'example-terminal-pod-test', actionLabel: 'Shell', keepAlive: true },
        { id: 'terminal-node-ctx-node', actionLabel: 'Shell', keepAlive: true },
        { id: 'ctx-previous-log', actionLabel: 'Previous logs', keepAlive: true },
        { id: 'logs-job-example', keepAlive: true },
        { id: 'shell-offline', needsReopen: true, keepAlive: true },
        { id: 'log-session', actionLabel: 'Logs', keepAlive: false },
    ])).toEqual({ shells: 2, logs: 2 });
});

it('measures actual p95 spacing, excludes duplicate frames and clears each interval', () => {
    const frames = frameSampler();
    expect(frames.sample()).toBeNull();
    let t = 0;
    frames.frame(t);
    frames.frame(t);
    for (let i = 1; i <= 20; i++) frames.frame(t += i);
    expect(frames.sample()).toBe(19);
    expect(frames.sample()).toBeNull();
    frames.frame(t + 16);
    expect(frames.sample()).toBe(16);
});

it('reports Go runtime usage and gaps, keeps missing counters distinct from zero and bounds sample history', () => {
    const data = (timestamp: number) => performanceSample({
        timestamp, memory: { sys: 85, heapReleased: 23, softLimit: 90 }, portForwards: { active: 0 },
    } as app.PerformanceMetrics, null, [], 500);
    expect(data(0)).toMatchObject({ memory: 62, limit: 90, frameTime: null, ports: 0, watchers: null });
    const series = remember([data(0), data(1), data(299600)], data(300001));
    expect(series.map(s => s.time)).toEqual([1, 299600, 300001]);
    expect(gapBetween(series[0], series[1])).toBe(true);
    expect(gapBetween(series[1], series[2])).toBe(false);
    expect(remember(series, data(300001))).toEqual(series);
    expect(remember(series, data(10))).toEqual([data(10)]);
});

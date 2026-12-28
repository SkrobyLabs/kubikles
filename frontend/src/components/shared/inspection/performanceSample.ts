import type { app } from 'wailsjs/go/models';
import type { BottomTab } from '~/context/UIContext';

type Retained = Pick<BottomTab, 'id' | 'keepAlive' | 'needsReopen' | 'actionLabel'>;

export function retainedTabs(tabs: Retained[]) {
    let shells = 0;
    let logs = 0;
    for (const tab of tabs) {
        if (!tab.keepAlive || tab.needsReopen) continue;
        if (tab.actionLabel === 'Shell' || /^(?:node-)?shell-|^terminal-node-/.test(tab.id)) shells++;
        if (tab.actionLabel === 'Logs' || tab.actionLabel === 'Previous logs' || /^logs-|^pod-logs\//.test(tab.id)) logs++;
    }
    return { shells, logs };
}

// Measure visible frame spacing. Restart after a pause or visibility change.
// This is not paint time and isn't available in the first backend sample.
export function frameSampler() {
    let last: number | undefined;
    let gaps: number[] = [];
    function frame(time: number) {
        if (last !== undefined && time > last && gaps.length < 4096) gaps.push(time - last);
        last = time;
    }
    function sample() {
        const batch = gaps;
        gaps = [];
        if (!batch.length) return null;
        batch.sort((a, b) => a - b);
        return batch[Math.ceil(batch.length * 0.95) - 1];
    }
    return { frame, sample };
}

export function performanceSample(m: app.PerformanceMetrics, frameTime: number | null, tabs: Retained[], interval: number) {
    const { sys, heapReleased, softLimit } = m.memory ?? {};
    // Same accounting as the Go runtime soft limit. OS residency and the webview are separate.
    const used = sys - heapReleased;
    return {
        time: m.timestamp,
        interval,
        memory: Number.isFinite(used) && used >= 0 ? used : null,
        limit: Number(softLimit) || 0,
        frameTime,
        watchers: readMetric(m.watchers?.active),
        ports: readMetric(m.portForwards?.active),
        configs: readMetric(m.portForwards?.configs),
        ingress: readMetric(m.ingressForwards?.active),
        streams: readMetric(m.logStreams?.active),
        ...retainedTabs(tabs),
    };
}

const readMetric = (metric: unknown) => typeof metric === 'number' && Number.isFinite(metric) ? metric : null;

export type PerformanceSample = ReturnType<typeof performanceSample>;

export function remember(history: PerformanceSample[], next: PerformanceSample): PerformanceSample[] {
    // A clock change should not leave the cursor on a future point.
    if (history.length && history[history.length - 1].time > next.time) return [next];
    return [...history.filter(s => s.time < next.time && s.time >= next.time - 300_000), next].slice(-601);
}

export function gapBetween(a: PerformanceSample, b: PerformanceSample) {
    return b.time - a.time > Math.max(a.interval, b.interval) * 2.5;
}

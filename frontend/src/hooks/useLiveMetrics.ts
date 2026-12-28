import { useState, useEffect, useCallback, useRef } from 'react';
import { connectionSetting } from '~/utils/contextPreferences';
import { useConfig, useK8s } from '../context';
import { startVisibleInterval } from '../utils/windowVisibility';
import { useMetricsRevision } from './useMetricSources';

interface LiveResult {
    listed?: number;
    oldestSampleAt?: number;
    available: boolean;
    source?: string;
    sourceLabel?: string;
    error?: string;
}

interface Reading<M> extends LiveResult {
    key: string;
    receivedAt?: number;
    metrics: M;
}

// Metric rows are flat. Keep the same map across unchanged polls so a
// visible table doesn't render every cell again on every timer tick.
function sameRows<T extends object>(a: Record<string, T>, b: Record<string, T>) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => {
        const row = a[key], next = b[key];
        return next && (Object.keys(row) as Array<keyof T>).every(k => row[k] === next[k]);
    });
}

export function useLiveMetrics<R extends LiveResult, M extends Record<string, object>>(
    read: (context: string, preference: string) => Promise<R>,
    transform: (result: R) => M, isVisible: boolean, isReady: boolean, autoPoll: boolean,
) {
    const { currentContext } = useK8s();
    const { getConfig } = useConfig();
    const revision = useMetricsRevision(currentContext);
    const preferred = getConfig('metrics.preferredSource') ?? 'auto';
    const interval = connectionSetting(getConfig, currentContext, 'metricsPollIntervalMs') ?? 30000;
    const key = JSON.stringify([currentContext, revision, preferred]);
    const sequence = useRef(0);
    const empty = useRef({} as M);
    const [last, setLast] = useState<Reading<M>>();
    const refresh = useCallback(async () => {
        if (!currentContext || !isVisible || !isReady) return;
        const seq = ++sequence.current;
        let next: Reading<M>;
        try {
            const result = await read(currentContext, preferred);
            next = { key, metrics: result.available ? transform(result) : empty.current, available: result.available,
                listed: result.listed, oldestSampleAt: result.oldestSampleAt, receivedAt: Date.now(),
                source: result.source, sourceLabel: result.sourceLabel, error: result.error };
        } catch (err) {
            next = { key, available: false, metrics: empty.current, error: err instanceof Error ? err.message : String(err) };
        }
        if (sequence.current !== seq) return;
        setLast(prev => {
            if (prev?.key !== key || !sameRows(prev.metrics, next.metrics)) return next;
            if (autoPoll && prev.source === next.source && prev.available === next.available &&
                prev.sourceLabel === next.sourceLabel && prev.error === next.error) return prev;
            return { ...next, metrics: prev.metrics };
        });
    }, [currentContext, preferred, isVisible, isReady, key, read, transform, autoPoll]);

    useEffect(() => {
        if (!isVisible || !isReady) return;
        const stop = startVisibleInterval(refresh, autoPoll ? interval : null);
        return () => {
            sequence.current++;
            stop();
        };
    }, [refresh, isVisible, isReady, interval, autoPoll]);

    const current = last?.key === key ? last : undefined;
    return {
        metrics: current?.metrics ?? empty.current, available: current?.available ?? null,
        loading: !!currentContext && isVisible && isReady && !current,
        receivedAt: current?.receivedAt, oldestSampleAt: current?.oldestSampleAt, listed: current?.listed,
        source: current?.source ?? null, sourceLabel: current?.sourceLabel, error: current?.error, refresh,
    };
}

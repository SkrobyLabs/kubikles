import { useEffect, useId, useRef, useState } from 'react';
import type { app } from 'wailsjs/go/models';
import { CancelMetricsRequest, ReadMetricsHistory } from 'wailsjs/go/app/App';
import { metricSourceLabel, useMetricSources } from './useMetricSources';

type Operation = 'pod' | 'node' | 'controller' | 'namespace' | 'nodeMemory';
type Target = Pick<app.MetricHistoryRequest, 'namespace' | 'name' | 'controllerType' | 'container'>;

// Hide previous results synchronously when either the resource or the
// resolved endpoint changes. Only the current request may publish a result.
export function useMetricHistory<O extends Operation>(
    operation: O, target: Target, duration: string,
    zoom: { startMs: number; endMs: number } | null, isStale: boolean,
) {
    const { data, history, historyError, loading: detecting } = useMetricSources(!isStale);
    const id = useId();
    const seq = useRef(0);
    const [last, setLast] = useState<{ key: string; value?: app.MetricHistory[O]; error?: string }>();
    const { name, namespace, container, controllerType } = target;
    const context = data?.context;
    const generation = data?.generation;
    const sourceID = history?.id;
    const startMs = zoom ? Math.round(zoom.startMs) : undefined;
    const endMs = zoom ? Math.round(zoom.endMs) : undefined;
    const key = sourceID && !isStale ? JSON.stringify([context, generation, sourceID, operation, name, namespace, container, controllerType, duration, startMs, endMs]) : '';
    useEffect(() => {
        if (!key || !context || !generation || !sourceID) {
            setLast(undefined);
            return;
        }
        const requestID = `history-${id}-${++seq.current}`;
        let active = true;
        let pending = true;
        ReadMetricsHistory({ requestID, context, generation, sourceID, operation, name, namespace, container,
            controllerType, duration, startMs, endMs }).then((result: app.MetricHistory) => {
            if (active) setLast({ key, value: result[operation] });
        }).catch((err: unknown) => {
            if (active) setLast({ key, error: err instanceof Error ? err.message : String(err) });
        }).finally(() => { pending = false; });
        return () => {
            active = false;
            if (pending) void CancelMetricsRequest(requestID).catch(() => {});
        };
    }, [key, id, context, generation, sourceID, operation, name, namespace, container, controllerType, duration, startMs, endMs]);
    const current = last?.key === key ? last : undefined;
    return {
        detecting, source: history && metricSourceLabel(history.endpoint), historyError,
        loading: !!key && !current, error: current?.error, data: current?.value,
    };
}

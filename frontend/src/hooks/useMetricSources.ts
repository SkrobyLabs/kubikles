import { useCallback, useEffect, useRef, useState } from 'react';
import type { app, k8s } from 'wailsjs/go/models';
import { GetMetricsSources, RescanMetricsSources } from 'wailsjs/go/app/App';
import { EventsOn } from 'wailsjs/runtime/runtime';
import { useK8s } from '../context';

export const backendNames = {
    prometheus: 'Prometheus', vmsingle: 'VictoriaMetrics single-node', vmcluster: 'VictoriaMetrics cluster',
};

export function metricSourceLabel(endpoint: k8s.MetricEndpoint) {
    const name = backendNames[endpoint.backend as keyof typeof backendNames] || endpoint.backend;
    const tenant = endpoint.tenant ? ' · tenant ' + endpoint.tenant : '';
    return `${name} · ${endpoint.namespace}/${endpoint.service}:${endpoint.port}${tenant}`;
}

export function useMetricsRevision(context: string) {
    const [revision, setRevision] = useState(0);
    useEffect(() => EventsOn('metrics-sources-changed', (name: string) => {
        if (name === context) setRevision(value => value + 1);
    }), [context]);
    return revision;
}

export function useMetricSources(enabled = true) {
    const { currentContext } = useK8s();
    const revision = useMetricsRevision(currentContext);
    const key = enabled && currentContext ? `${currentContext}/${revision}` : '';
    const [state, setState] = useState<{ key: string; data?: app.MetricSources; error?: string }>();
    const seq = useRef(0);
    const activeKey = useRef(key);
    const refresh = useCallback(async (rescan = false) => {
        // A host event can start a new revision before Select finishes.
        // Its older callback must never supersede that revision's request.
        if (!key || activeKey.current !== key) return;
        const request = ++seq.current;
        setState(undefined);
        try {
            const fetch = rescan ? RescanMetricsSources : GetMetricsSources;
            const data = await fetch(currentContext);
            if (seq.current === request && data.context === currentContext) setState({ key, data });
        } catch (err) {
            if (seq.current === request) setState({ key, error: err instanceof Error ? err.message : String(err) });
        }
    }, [currentContext, key]);
    useEffect(() => {
        activeKey.current = key;
        void refresh();
        return () => { activeKey.current = ''; seq.current++; };
    }, [refresh, key]);
    const current = state?.key === key ? state : undefined;
    const data = current?.data;
    const source = data?.sources?.find(item => item.id === data.history.sourceID);
    return {
        data, refresh, loading: !!key && !current, error: current?.error,
        history: !data?.history.problem ? source : undefined,
        historyError: current?.error || (data?.clusterChanged ? data.discoveryError : data?.history.problem),
    };
}

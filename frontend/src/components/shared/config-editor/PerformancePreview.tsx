import { useSyncExternalStore } from 'react';
import { GetPerformanceMetrics } from 'wailsjs/go/app/App';
import type { app } from 'wailsjs/go/models';
import { useConfig, useK8s } from '~/context';
import { usePerformancePanel } from '~/hooks/usePerformancePanel';
import { ensureViewsInfo, getDegradedKinds, getAvailabilityVersion, subscribeAvailability } from '~/lib/views/availability';
import { useRelated } from '../inspection/related';

function Rate({ label, ms, span, unit }: { label: string; ms: number; span: number; unit: string }) {
    const rate = span / ms;
    const tickRate = Math.min(100, rate);
    return <div className="preference-rate">
        <div className="inspection-line"><strong>{label}</strong><span>{Number(rate.toFixed(1))} / {unit}</span></div>
        <div className="preference-ticks" aria-hidden="true">
            {Array.from({ length: Math.ceil(tickRate) }, (_, i) =>
                <i key={i} style={{ left: `${i / tickRate * 100}%` }}/>)}
        </div>
    </div>;
}

export default function PerformancePreview() {
    const { config: { performance: tuning }, closeConfigEditor } = useConfig();
    const { connectionMode } = useK8s();
    const { openPerformancePanel } = usePerformancePanel();
    const counters = useRelated<app.PerformanceMetrics>('performance-settings', true, GetPerformanceMetrics);
    const views = useRelated('view-support', true, ensureViewsInfo);
    useSyncExternalStore(subscribeAvailability, getAvailabilityVersion, getAvailabilityVersion);
    const degraded = getDegradedKinds();
    return <aside className="preference-preview">
        <h4>Current session</h4>
        <div className="preference-example">
            <strong>Active watches</strong>
            <span>{counters.loading ? 'Reading…' : counters.value?.watchers?.active ?? 'Unavailable'}</span>
            <button className="inspection-link" disabled={counters.loading} onClick={counters.reload}>Refresh sample</button>
        </div>
        <p>{connectionMode === 'streaming' ? 'Streaming' : 'Polling'}{counters.value?.timestamp
            ? ` · Sampled ${new Date(counters.value.timestamp).toLocaleTimeString()}` : ''}</p>
        <h4>Timing preview</h4>
        <Rate label="Performance samples" ms={tuning.pollIntervalMs} span={60000} unit="min"/>
        <Rate label="Batch windows" ms={tuning.eventCoalescerMs} span={1000} unit="s"/>
        <p>Configured rates while visible. Batches combine events across watches. No updates are sent for empty windows.</p>
        <h4>Windowed lists</h4>
        <p>{!tuning.viewStore ? 'Off by preference' : views.loading ? 'Checking support…' :
            views.value?.enabled ? `Requested for ${views.value.types.length} supported kinds${views.value.dynamic ? ' and custom resources' : ''}.`
                : 'Requested, unavailable on this backend.'}</p>
        {degraded.length > 0 && <p className="inspection-warning">{degraded.length} kinds using fallback lists</p>}
        <h4>Next context switch</h4>
        <p>{tuning.forceHttp1 ? 'Force HTTP/1.1' : 'Automatic HTTP version'} · {tuning.clientPoolSize} extra {tuning.clientPoolSize === 1 ? 'connection' : 'connections'}</p>
        <button className="inspection-link" onClick={() => { closeConfigEditor(); openPerformancePanel(); }}>
            Open performance panel
        </button>
    </aside>;
}

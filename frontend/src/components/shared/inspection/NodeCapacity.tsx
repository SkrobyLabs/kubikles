import React, { useMemo, useState } from 'react';
import { ListPodsForNode } from 'wailsjs/go/app/App';
import { useK8s, useUI } from '~/context';
import { useNodeMetrics } from '~/hooks/useNodeMetrics';
import { usePodMetrics } from '~/hooks/usePodMetrics';
import { formatBytes, formatCpu } from '~/utils/formatting';
import { getPodResourceRequests, parseCpuQuantity, parseMemoryQuantity } from '~/utils/resourceQuantities';
import PodDetails from '../PodDetails';
import { useTabActive } from '../log-viewer/TabActiveContext';
import { Bar, ReadNotice, useRelated } from './related';

export function NodeCapacity({ node, onHistory }: { node: any; onHistory: () => void }) {
    const { currentContext } = useK8s();
    const { openTab } = useUI();
    const active = useTabActive();
    const name = node.metadata?.name;
    const [by, setBy] = useState<'cpu' | 'memory'>('memory');
    const [basis, setBasis] = useState<'requests' | 'usage'>('requests');
    const [all, setAll] = useState(false);
    const residents = useRelated<any[]>(`node/${name}/${node.metadata?.uid}`, !!name, async () => (await ListPodsForNode(name)) || []);
    const live = useNodeMetrics(active);
    const pods = usePodMetrics(active, basis === 'usage');
    const metric = live.metrics[name];
    const alloc = node.status?.allocatable;
    const cpu = parseCpuQuantity(alloc?.cpu);
    const memory = parseMemoryQuantity(alloc?.memory);
    const sortingCPU = by === 'cpu';
    const format = sortingCPU ? formatCpu : formatBytes;
    const ranked = useMemo(() => (residents.value || [])
        .filter(p => !['Succeeded', 'Failed'].includes(p.status?.phase))
        .map(p => {
            const id = `${p.metadata?.namespace}/${p.metadata?.name}`;
            const requests = getPodResourceRequests(p);
            const observed = pods.metrics[id];
            const value = basis === 'requests' ? sortingCPU ? requests.cpuMillis : requests.memBytes
                : sortingCPU ? observed?.cpuUsage : observed?.memoryUsage;
            return { id, p, value };
        }).sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || a.id.localeCompare(b.id)),
        [residents.value, pods.metrics, basis, sortingCPU]);

    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Allocatable resources</h3>
            <button className="inspection-link" onClick={onHistory}>Metrics history</button>
        </div>
        <div className="inspection-table">
            <table>
                <thead><tr><th>Resource</th><th>Usage</th><th>Requested</th><th>Allocatable</th></tr></thead>
                <tbody>{[
                    { label: 'CPU', value: metric?.cpuUsage, requests: metric?.cpuRequested, total: cpu, format: formatCpu },
                    { label: 'Memory', value: metric?.memoryUsage, requests: metric?.memRequested, total: memory, format: formatBytes },
                ].map(row => <tr key={row.label}>
                    <th>{row.label}</th><td>{row.value != null ? row.format(row.value) : '—'} <Bar value={row.value} max={row.total} label={row.label} /></td>
                    <td>{row.requests == null ? '—' : row.format(row.requests)}</td>
                    <td>{row.total ? row.format(row.total) : '—'}</td>
                </tr>)}</tbody>
            </table>
        </div>
        <p className="inspection-message">{live.sourceLabel || (live.loading ? 'Reading usage…' : live.error || 'Live usage unavailable')}</p>
        <div className="inspection-line">
            <h3>Resident pods {residents.value && `· ${ranked.length}`}</h3>
            <div className="workspace-segment" role="group" aria-label="Rank pods by">
                <button aria-pressed={by === 'cpu'} onClick={() => setBy('cpu')}>CPU</button>
                <button aria-pressed={by === 'memory'} onClick={() => setBy('memory')}>Memory</button>
            </div>
            <div className="workspace-segment" role="group" aria-label="Measurement">
                <button aria-pressed={basis === 'requests'} onClick={() => setBasis('requests')}>Requests</button>
                <button aria-pressed={basis === 'usage'} onClick={() => setBasis('usage')}>Usage</button>
            </div>
        </div>
        <ReadNotice state={residents} resource="resident pods" />
        {basis === 'usage' && <p className="inspection-message">{pods.sourceLabel || pods.error || (pods.loading ? 'Reading usage…' : 'Live pod usage unavailable')}</p>}
        {residents.value && !ranked.length && <p className="inspection-message">No active pods on this node.</p>}
        {ranked.slice(0, all ? undefined : 6).map(({ id, p, value }) =>
            <button className="resident-entry" key={p.metadata?.uid || id} title={`Open ${id} on ${currentContext}`}
                onClick={() => openTab({
                    id: `details-pod-${currentContext}-${id}`, title: p.metadata.name, context: currentContext,
                    resourceMeta: { kind: 'Pod', namespace: p.metadata.namespace, name: p.metadata.name },
                    content: <PodDetails pod={p} tabContext={currentContext} />,
                })}>
                <span className="truncate">{id}</span>
                <Bar value={value} max={sortingCPU ? cpu : memory} label={`${basis} of allocatable ${by}`} />
                <span>{value == null ? '—' : format(value)}</span>
            </button>)}
        {ranked.length > 6 && <button className="inspection-link" onClick={() => setAll(!all)}>{all ? 'Show top six' : `Show all ${ranked.length}`}</button>}
    </section>;
}

import React, { useState } from 'react';
import {
    ListPods, ListDeployments, ListDaemonSets, ListStatefulSets, ListReplicaSets, ListJobs,
    ListCronJobs, ListIngresses, ListServiceAccounts,
} from 'wailsjs/go/app/App';
import { ObjectLink } from './ObjectLink';
import { useRelated, ReadNotice } from './related';
import { consumers, type Consumer } from './consumers';
import type { DataKind } from './dataDraft';

export function useConsumers(kind: DataKind, namespace: string, name: string, enabled: boolean) {
    const [scanning, setScanning] = useState(false);
    const state = useRelated(['references', kind, namespace, name].join('/'), enabled && scanning, async () => {
        const readers: Record<string, (id: string, namespace: string) => Promise<any[]>> = {
            Pod: ListPods, Deployment: ListDeployments, DaemonSet: ListDaemonSets, StatefulSet: ListStatefulSets,
            ReplicaSet: ListReplicaSets, Job: ListJobs, CronJob: ListCronJobs,
        };
        if (kind === 'Secret') Object.assign(readers, { Ingress: ListIngresses, ServiceAccount: ListServiceAccounts });
        const failed: string[] = [];
        const data = await Promise.all(Object.entries(readers).map(async ([type, list]) => {
            try {
                return (await list('', namespace) ?? []).flatMap(item => consumers(type, item, kind, namespace, name));
            } catch { failed.push(type); return []; }
        }));
        return { failed, refs: data.flat() };
    });
    return { state, scanning, scan: () => scanning ? state.reload() : setScanning(true) };
}

export function ConsumerList({ result, focus, keys }: {
    result: ReturnType<typeof useConsumers>; focus?: string; keys: string[];
}) {
    const { state, scan, scanning } = result;
    const [all, setAll] = useState(false);
    const [limit, setLimit] = useState(16);
    const selection = focus && !all ? focus : '';
    const refs = state.value?.refs.filter(r => !selection || !r.key || r.key === selection);
    const [selected, select] = useState<Consumer>();
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Consumers {refs && '· ' + refs.length}</h3>
            {focus && scanning && <button type="button" className="inspection-link" onClick={() => setAll(!all)}>{all ? 'Focused key' : 'All keys'}</button>}
            <button className="workspace-control" onClick={scan} disabled={state.loading}>{scanning ? 'Refresh references' : 'Find consumers'}</button>
        </div>
        {!scanning && <p className="inspection-message">Check visible pods and templates in this namespace for volume and environment references.</p>}
        <ReadNotice state={state} resource="consumers" />
        {!!state.value?.failed.length && <p className="inspection-message warning">Incomplete · could not list {state.value.failed.join(', ')}.</p>}
        {refs?.length === 0 && <p className="inspection-message">No visible references{selection && ' to ' + selection}.</p>}
        {!!refs?.length && <>
            <p className="inspection-message">References in live objects and templates. Environment and subPath changes need new containers.</p>
            <div className="inspection-table">
                <table aria-label="Consumers"><thead><tr><th>Source</th><th>Key</th><th>Delivery · select for path</th></tr></thead>
                    <tbody>{refs.slice(0, limit).map(r => <React.Fragment key={r.kind + r.item.metadata.name + r.path}>
                        <tr>
                            <td className="wrap">{r.kind} · <ObjectLink kind={r.kind} item={r.item} /></td>
                            <td className="wrap">{r.key || 'All keys'}{r.optional && ' · optional'}
                                {r.key && !keys.includes(r.key) && <span className="inspection-warning"> · missing in draft</span>}</td>
                            <td className="wrap"><button className="inspection-link" aria-expanded={r === selected}
                                onClick={() => select(r === selected ? undefined : r)}>{r.delivery}</button></td>
                        </tr>
                        {r === selected && <tr><td colSpan={3} className="wrap"><code>{r.path}</code>{r.hosts?.length ? ' · ' + r.hosts.join(', ') : ''}</td></tr>}
                    </React.Fragment>)}</tbody>
                </table>
            </div>
            {refs.length > limit && <button className="inspection-link mt-2" onClick={() => setLimit(n => n + 40)}>More references</button>}
        </>}
    </section>;
}

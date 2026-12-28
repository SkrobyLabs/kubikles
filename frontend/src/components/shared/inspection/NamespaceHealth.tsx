import React, { useMemo, useState } from 'react';
import {
    ListNamespaces, ListPods, ListDeployments, ListStatefulSets, ListDaemonSets, ListJobs, ListResourceQuotas,
} from 'wailsjs/go/app/App';
import { useK8s, useUI } from '~/context';
import { formatAge } from '~/utils/formatting';
import { ReadNotice, useRelated } from './related';
import { byNamespace, quotaRows, workloadConcern } from './observations';
import { ObjectLink } from './ObjectLink';

export function ScopeNamespace({ name, label, view = 'pods' }: { name: string; label?: string; view?: string }) {
    const { setSelectedNamespaces } = useK8s();
    const { navigateWithSearch } = useUI();
    return <button className="inspection-link" title={`Scope this context tab to ${name} and open ${view}`}
        onClick={() => { setSelectedNamespaces([name]); navigateWithSearch(view, ''); }}>
        {label || 'Scope this tab'}
    </button>;
}

function useCollection(kind: string, ns: string, list: (request: string, ns: string) => Promise<any[]>) {
    return useRelated(`${kind}/${ns}`, true, async () => byNamespace(await list('', ns) || []));
}

export function NamespaceHealth({ namespace }: { namespace?: any }) {
    const [term, setTerm] = useState('');
    const [limit, setLimit] = useState(60);
    const ns = namespace?.metadata?.name || '';
    const inventory = useRelated<any[]>('namespaces', !namespace, () => ListNamespaces(''));
    const pods = useCollection('Pod', ns, ListPods);
    const deployments = useCollection('Deployment', ns, ListDeployments);
    const stateful = useCollection('StatefulSet', ns, ListStatefulSets);
    const daemon = useCollection('DaemonSet', ns, ListDaemonSets);
    const jobs = useCollection('Job', ns, ListJobs);
    const quotas = useCollection('ResourceQuota', ns, ListResourceQuotas);
    const sources = { Pod: pods, Deployment: deployments, StatefulSet: stateful, DaemonSet: daemon, Job: jobs };
    const partial = Object.values(sources).some(s => s.error);
    const reading = Object.values(sources).some(s => s.loading);
    const rows = useMemo(() => (namespace ? [namespace] : inventory.value || []).map((item: any) => {
        const name: string = item.metadata?.name;
        const problems = Object.entries(sources).flatMap(([kind, result]) => (result.value?.get(name) || []).flatMap(workload => {
            const reason = workloadConcern(kind, workload);
            return reason ? [{ kind, workload, reason }] : [];
        }));
        const bounds = (quotas.value?.get(name) || []).flatMap(quotaRows)
            .sort((a, b) => (a.fraction ?? Infinity) - (b.fraction ?? Infinity));
        const terminating = item.status?.phase === 'Terminating' || !!item.metadata?.deletionTimestamp;
        return { name, item, problems, bounds, terminating };
    }).sort((a, b) => Number(b.terminating) - Number(a.terminating) || b.problems.length - a.problems.length ||
        (a.bounds[0]?.fraction ?? Infinity) - (b.bounds[0]?.fraction ?? Infinity) || a.name.localeCompare(b.name)),
    [namespace, inventory.value, pods.value, deployments.value, stateful.value, daemon.value, jobs.value, quotas.value]);
    const filtered = rows.filter(r => r.name.includes(term.trim().toLowerCase()));

    return <section className="inspection-card" aria-label="Namespace health">
        {!namespace && <div className="inspection-line">
            <h3>Namespaces · {filtered.length}</h3>
            <input type="search" className="workspace-filter" placeholder="Filter namespaces…" aria-label="Filter health by namespace"
                value={term} onChange={e => setTerm(e.target.value)} />
        </div>}
        <p className="inspection-message">Counts include pending or unready pods, controller shortfalls and failed Jobs. A pod and its owner can both appear.</p>
        {Object.entries({ namespaces: inventory, ...sources, ResourceQuota: quotas }).map(([kind, state]) =>
            state.error && <ReadNotice key={kind} state={state} resource={kind} />)}
        {(reading || inventory.loading || quotas.loading) && <p className="inspection-message" role="status">Reading workload and quota listings…</p>}
        <div className="inspection-table"><table>
            <thead><tr><th>Namespace</th><th>Needs attention</th><th>Quota remaining</th><th>Terminating</th><th>Scope</th></tr></thead>
            <tbody>{filtered.slice(0, limit).map(({ name, item, problems, bounds, terminating }) => {
                const deletion = item.metadata?.deletionTimestamp;
                return <tr key={name} data-highlight={terminating}>
                    <td>{namespace ? name : <ObjectLink kind="Namespace" item={item} />}</td>
                    <td className="wrap">
                        {problems.length > 0 ? <details open={!!namespace}>
                            <summary className="inspection-summary inspection-warning">{problems.length} flagged{partial && ' · partial'}</summary>
                            {problems.map(({ kind, workload, reason }) => <div key={workload.metadata?.uid || kind + workload.metadata?.name} className="py-1">
                                {kind} <ObjectLink kind={kind} item={workload} /> · {reason}
                            </div>)}
                        </details> : reading ? 'Reading…' : partial ? 'Unknown · partial' : 'None found'}
                    </td>
                    <td className="wrap">{quotas.loading ? 'Reading…' : quotas.error ? 'Unavailable' : !bounds.length ? 'No limits found' :
                        <details open={!!namespace}>
                            <summary className="inspection-summary">{bounds[0].key} · {bounds[0].fraction == null ? 'Unknown' : `${Math.round(100 * bounds[0].fraction)}%`}</summary>
                            {bounds.map(b => <div className="py-1" key={b.quota.metadata?.name + b.key}>
                                <ObjectLink kind="ResourceQuota" item={b.quota} /> · {b.key} · used {b.used ?? '—'} / {b.hard}
                            </div>)}
                        </details>}
                    </td>
                    <td title={deletion}>{deletion ? formatAge(deletion) : terminating ? 'Age unknown' : '—'}</td>
                    <td><ScopeNamespace name={name} /></td>
                </tr>;
            })}</tbody>
        </table></div>
        {filtered.length > limit && <button className="inspection-link" onClick={() => setLimit(n => n + 60)}>Show more</button>}
        {!filtered.length && !inventory.loading && !inventory.error && <p className="inspection-message">No matching namespaces.</p>}
    </section>;
}

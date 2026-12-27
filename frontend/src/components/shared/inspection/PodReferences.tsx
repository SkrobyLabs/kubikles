import React, { useState } from 'react';
import { ListPods } from 'wailsjs/go/app/App';
import { getEffectivePodStatus } from '~/utils/k8s-helpers';
import { ready } from './observations';
import { ObjectLink } from './ObjectLink';
import { ReadNotice, useRelated } from './related';

export function PodReferences({ pods, empty = 'No matching pods.', extra, extraTitle }: {
    pods: any[]; empty?: string; extra?: (pod: any) => React.ReactNode; extraTitle?: string;
}) {
    const [limit, setLimit] = useState(20);
    const [query, setQuery] = useState('');
    if (pods.length === 0) return <p className="inspection-message">{empty}</p>;
    const filtered = pods.filter(p => `${p.metadata?.namespace}/${p.metadata?.name} ${p.spec?.nodeName || ''}`.includes(query.trim().toLowerCase()));
    return <>
        {pods.length > 8 && <div className="inspection-line">
            <input type="search" className="workspace-filter" aria-label="Filter related pods" placeholder="Namespace, pod or node…"
                value={query} onChange={e => setQuery(e.target.value)} />
            <span className="inspection-message">{filtered.length} of {pods.length}</span>
        </div>}
        <div className="inspection-table"><table aria-label="Related pods">
            <thead><tr><th>Namespace / Pod</th><th>State</th><th>Ready</th>{extra && <th>{extraTitle}</th>}<th>Node</th></tr></thead>
            <tbody>{filtered.slice(0, limit).map(p => <tr key={p.metadata?.uid || p.metadata?.namespace + '/' + p.metadata?.name}>
                <td><ObjectLink kind="Pod" item={p}>{p.metadata?.namespace} / {p.metadata?.name}</ObjectLink></td>
                <td>{getEffectivePodStatus(p)}</td>
                <td>{ready(p) == null ? 'Unknown' : ready(p) ? 'Yes' : 'No'}</td>
                {extra && <td>{extra(p)}</td>}
                <td>{p.spec?.nodeName ? <ObjectLink kind="Node" name={p.spec.nodeName} /> : 'Unscheduled'}</td>
            </tr>)}</tbody>
        </table></div>
        {limit < filtered.length && <button className="inspection-link" onClick={() => setLimit(n => n + 40)}>Show more</button>}
    </>;
}

export function PriorityReferences({ name }: { name: string }) {
    const [open, setOpen] = useState(false);
    const read = useRelated('priority/' + name, open, async () =>
        ((await ListPods('', '')) || []).filter((pod: any) => pod.spec?.priorityClassName === name));
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Referencing pods{read.value && ` · ${read.value.length}`}</h3>
            <button type="button" className="workspace-control" aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? 'Hide pods' : 'Find pods'}
            </button>
        </div>
        <p className="inspection-message">Checks the assigned priority class across namespaces. Pods without an explicit class name are excluded.</p>
        <ReadNotice state={read} resource="pods across namespaces" />
        {open && read.value && <PodReferences pods={read.value} extraTitle="Assigned priority" extra={pod => pod.spec?.priority ?? '—'} />}
    </section>;
}

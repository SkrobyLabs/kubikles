import React, { useMemo, useState } from 'react';
import { ListPods, ListReplicaSets } from 'wailsjs/go/app/App';
import { ReadNotice, useRelated } from './related';
import { belongsTo } from './observations';
import { ObjectLink } from './ObjectLink';
import { PodReferences } from './PodReferences';
import { RelatedEvents } from './EventTrail';
import FieldChanges from './FieldChanges';

const revision = (rs: any): string => rs?.metadata?.annotations?.['deployment.kubernetes.io/revision'] || '—';
const idOf = (rs: any): string => rs?.metadata?.uid || rs?.metadata?.name;
const controller = (rs: any) => rs.metadata?.ownerReferences?.find((ref: any) => ref.controller);
const sortRevision = (a: any, b: any) => (Number(revision(b)) || 0) - (Number(revision(a)) || 0) ||
    String(b.metadata?.creationTimestamp || '').localeCompare(a.metadata?.creationTimestamp || '');

function OwnedPods({ replicaSet }: { replicaSet: any }) {
    const pods = useRelated<any[]>('replicaset/' + idOf(replicaSet), true, async () =>
        ((await ListPods('', replicaSet.metadata.namespace)) || []).filter((pod: any) => belongsTo(pod, replicaSet, 'ReplicaSet')));
    return <>
        <ReadNotice resource="pods" state={pods} />
        {pods.value && <PodReferences pods={pods.value} empty="No pods owned by this ReplicaSet." />}
    </>;
}

export function ReplicaEvidence({ replicaSet }: { replicaSet: any }) {
    const ref = controller(replicaSet);
    const shortfall = (replicaSet.status?.readyReplicas || 0) < (replicaSet.spec?.replicas ?? 1);
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Revision {revision(replicaSet)}</h3>
            {ref ? <ObjectLink kind={ref.kind} name={ref.name} namespace={replicaSet.metadata.namespace} uid={ref.uid}>
                {ref.kind} / {ref.name}
            </ObjectLink> : <span className="inspection-warning">No controller reference</span>}
        </div>
        <OwnedPods replicaSet={replicaSet} />
        <RelatedEvents kind="ReplicaSet" item={replicaSet} initiallyOpen={shortfall} />
    </section>;
}

function RevisionTable({ sets }: { sets: any[] }) {
    const [openId, setOpenId] = useState('');
    const [otherId, setOtherId] = useState('');
    const selected = sets.find(rs => idOf(rs) === openId);
    const others = sets.filter(rs => idOf(rs) !== openId);
    const other = others.find(rs => idOf(rs) === otherId) || others[0];
    if (!sets.length) return <p className="inspection-message">No retained ReplicaSets found for this owner.</p>;
    return <>
        <div className="inspection-table"><table aria-label="Retained revisions">
            <thead><tr><th>Revision</th><th>ReplicaSet</th><th>Desired</th><th>Ready</th><th>Available</th></tr></thead>
            <tbody>{sets.map(rs => {
                const id = idOf(rs);
                const desired = rs.spec?.replicas ?? 1;
                const ready = rs.status?.readyReplicas ?? 0;
                return <tr key={id} data-highlight={openId === id}
                    className={!desired && !ready ? 'text-gray-400' : ''}>
                    <td><button className="inspection-link" aria-expanded={openId === id} onClick={() => {
                        setOpenId(id === openId ? '' : id);
                        setOtherId('');
                    }}>{openId === id ? '▾' : '▸'} Revision {revision(rs)}</button></td>
                    <td><ObjectLink kind="ReplicaSet" item={rs} /></td>
                    <td>{desired}</td><td className={ready < desired ? 'inspection-warning' : ''}>{ready}</td>
                    <td>{rs.status?.availableReplicas ?? 0}</td>
                </tr>;
            })}</tbody>
        </table></div>
        {selected && <div key={openId} className="inspection-stack mt-3">
            <h3>Pods · {selected.metadata.name}</h3>
            <OwnedPods replicaSet={selected} />
            <RelatedEvents kind="ReplicaSet" item={selected} />
            {other ? <>
                <label className="inspection-line">Compare template with
                    <select className="workspace-control min-w-0 max-w-full" value={idOf(other)} onChange={e => setOtherId(e.target.value)}>
                        {others.map(rs => <option key={idOf(rs)} value={idOf(rs)}>Revision {revision(rs)} · {rs.metadata.name}</option>)}
                    </select>
                </label>
                <FieldChanges before={other.spec?.template} after={selected.spec?.template}
                    left={'Rev ' + revision(other)} right={'Rev ' + revision(selected)}
                    mask={path => /\.env([.\[]|$)/.test(path) && !path.includes('valueFrom')} />
            </> : <p className="inspection-message">Only one retained template is available.</p>}
        </div>}
    </>;
}

export function DeploymentRevisions({ deployment }: { deployment: any }) {
    const meta = deployment.metadata;
    const history = useRelated<any[]>(`revisions/${idOf(deployment)}/${meta.resourceVersion || ''}`, !!meta.namespace,
        async () => ((await ListReplicaSets('', meta.namespace)) || [])
            .filter((rs: any) => belongsTo(rs, deployment, 'Deployment')).sort(sortRevision));
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Rollout history</h3>
            <button className="inspection-link" onClick={history.reload}>Refresh revisions</button>
        </div>
        {deployment.status?.observedGeneration != null && deployment.status.observedGeneration < meta.generation &&
            <p className="inspection-message warning">Controller has yet to observe generation {meta.generation}.</p>}
        <ReadNotice resource="ReplicaSets" state={history} />
        {history.value && <RevisionTable sets={history.value} />}
    </section>;
}

function OwnerBranch({ sets }: { sets: any[] }) {
    const [open, setOpen] = useState(false);
    const first = sets[0];
    const ref = controller(first);
    const ready = sets.reduce((n, rs) => n + (rs.status?.readyReplicas ?? 0), 0);
    const desired = sets.reduce((n, rs) => n + (rs.spec?.replicas ?? 1), 0);
    return <details className="event-group" onToggle={e => setOpen(e.currentTarget.open)}>
        <summary className="inspection-summary">
            <span>{first.metadata.namespace} / {ref ? ref.kind + ' / ' + ref.name : 'No controller reference · ' + first.metadata.name}</span>
            <span>{sets.length} retained</span>
            <span className={ready < desired ? 'inspection-warning' : ''}>{ready} / {desired} ready</span>
        </summary>
        {open && <RevisionTable sets={sets} />}
    </details>;
}

export function Owners({ read }: { read: () => Promise<any[]> }) {
    const result = useRelated('owners', true, read);
    const [missingOnly, setMissingOnly] = useState(false);
    const branches = useMemo(() => {
        const map = new Map<string, any[]>();
        for (const rs of result.value || []) {
            const ref = controller(rs);
            if (missingOnly && ref) continue;
            const key = JSON.stringify([rs.metadata?.namespace, ref?.kind, ref?.name, ref?.uid || idOf(rs)]);
            if (!map.has(key)) map.set(key, []);
            map.get(key)!.push(rs);
        }
        return Array.from(map, ([key, sets]) => ({ key, sets: sets.sort(sortRevision) }));
    }, [result.value, missingOnly]);
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Controller groups · {branches.length}</h3>
            <button className="workspace-control" aria-pressed={missingOnly} onClick={() => setMissingOnly(!missingOnly)}>Missing controller only</button>
        </div>
        <ReadNotice resource="ReplicaSets" state={result} />
        {branches.map(({ key, sets }) => <OwnerBranch key={key} sets={sets} />)}
        {result.value && !branches.length && <p className="inspection-message">No matching ReplicaSets.</p>}
    </section>;
}

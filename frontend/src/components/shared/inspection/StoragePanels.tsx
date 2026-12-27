import React, { useMemo, useState } from 'react';
import { ListPods, ListStorageClasses } from 'wailsjs/go/app/App';
import { formatAge } from '~/utils/formatting';
import { isDefaultStorageClass } from '~/features/storage/storageclass/semantics';
import { ObjectLink } from './ObjectLink';
import { ReadNotice, useRelated, type ReadState } from './related';
import { readNamed } from './readNamed';
import { claimIdentity, classSettings, consumersByClaim } from './storage';
import { RelatedEvents } from './EventTrail';
import FieldChanges from './FieldChanges';
import { ResultTable } from './ResultTable';

type Group = { read: () => Promise<any[]> };

function request(pvc: any) {
    return pvc.spec?.resources?.requests?.storage || '—';
}

function ClaimClass({ item }: { item: any }) {
    const name = item.spec?.storageClassName;
    return name ? <ObjectLink kind="StorageClass" name={name} /> : <span>{name === '' ? 'No class' : 'Unassigned'}</span>;
}

export function Provisioning({ claim, storage }: { claim: any; storage: ReadState<any> }) {
    const { namespace, name, uid, creationTimestamp } = claim.metadata;
    const pending = claim.status?.phase === 'Pending';
    const pods = useRelated<any[]>(`claims/${namespace}/${uid || name}`, !!namespace, () => ListPods('', namespace));
    const consumers = consumersByClaim(pods.value || []).get(namespace + '/' + name) || [];
    const sc = storage.value;
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Provisioning and mounts</h3>
            {pending && <span className="inspection-warning" title={creationTimestamp}>Pending · age {formatAge(creationTimestamp)}</span>}
        </div>
        <div className="inspection-line">
            <span>{request(claim)} requested</span>
            <ClaimClass item={claim} />
            {claim.spec?.volumeName && <ObjectLink kind="PersistentVolume" name={claim.spec.volumeName} />}
        </div>
        <ReadNotice resource="storage class" state={storage} />
        {sc && <p className="inspection-message">{sc.provisioner} · {sc.volumeBindingMode || 'Immediate'} · {sc.allowVolumeExpansion ? 'Expandable' : 'Expansion disabled'}</p>}
        <ReadNotice resource="pods referencing this claim" state={pods} />
        {!pods.loading && !pods.error && <ResultTable title="Declared mounts" rows={consumers} empty="No visible pods reference this claim."
            headers={['Pod', 'Phase', 'Container · mount or device']}
            render={({ pod, mounts }) => <tr key={pod.metadata.uid}>
                <td><ObjectLink kind="Pod" item={pod} /></td><td>{pod.status?.phase || 'Unknown'}</td>
                <td className="wrap">{mounts.length ? mounts.map(m => <p key={m}>{m}</p>) : 'Referenced only'}</td>
            </tr>} />}
        <RelatedEvents kind="PersistentVolumeClaim" item={claim} initiallyOpen={pending} />
    </section>;
}

export function ClaimUsage({ read, namespaces }: Group & { namespaces: string[] }) {
    const claims = useRelated<any[]>('filtered claims', true, read);
    const [waiting, setWaiting] = useState(false);
    const pods = useRelated<any[]>(JSON.stringify(namespaces), !!claims.value?.length, async () => {
        const items: any[] = [];
        const scope = namespaces.includes('*') ? [''] : [...new Set(claims.value?.map(c => c.metadata.namespace))];
        for (const ns of scope) items.push(...await ListPods('', ns) || []);
        return items;
    });
    const index = useMemo(() => consumersByClaim(pods.value || []), [pods.value]);
    const pending = (c: any) => c.status?.phase === 'Pending';
    const rows = (claims.value || []).filter(c => !waiting || pending(c)).sort((a, b) =>
        Number(pending(b)) - Number(pending(a)) || String(a.metadata.creationTimestamp).localeCompare(b.metadata.creationTimestamp));
    return <section className="inspection-card">
        <div className="inspection-line"><h3>Claims by age</h3>
            <button className="workspace-control" aria-pressed={waiting} onClick={() => setWaiting(!waiting)}>
                Pending · {claims.value?.filter(pending).length || 0}
            </button>
        </div>
        <ReadNotice state={claims} resource="claims" />
        <ReadNotice state={pods} resource="pods" />
        {claims.value && <ResultTable rows={rows} title="Claim usage"
            headers={['Claim', 'Phase · age', 'Request', 'Class', 'Volume', 'Referencing pods']}
            render={c => {
                const key = c.metadata.namespace + '/' + c.metadata.name;
                const consumers = index.get(key);
                return <tr key={key}>
                    <td><ObjectLink kind="PersistentVolumeClaim" item={c}>{key}</ObjectLink></td>
                    <td className={pending(c) ? 'inspection-warning' : ''}>{c.status?.phase || 'Unknown'} · {formatAge(c.metadata.creationTimestamp)}</td>
                    <td>{request(c)}</td><td><ClaimClass item={c} /></td>
                    <td><ObjectLink kind="PersistentVolume" name={c.spec?.volumeName} /></td>
                    <td>{!pods.value ? 'Unknown' : consumers?.length ? consumers.map(({ pod }) =>
                        <p key={pod.metadata.uid}><ObjectLink kind="Pod" item={pod} /></p>) : 'None'}</td>
                </tr>;
            }} />}
    </section>;
}

export function RecordedClaim({ volume }: { volume: any }) {
    const ref = volume.spec?.claimRef;
    const claim = useRelated<any>(JSON.stringify(ref), !!ref?.name && !!ref?.namespace, () =>
        readNamed({ kind: 'PersistentVolumeClaim', namespace: ref.namespace, name: ref.name }));
    if (!ref) return null;
    const status = claimIdentity(volume, claim.value);
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Recorded claim</h3><span>{volume.status?.phase} · {volume.spec?.persistentVolumeReclaimPolicy}</span>
        </div>
        <p className="text-sm">{ref.namespace}/{ref.name}</p>
        <p className="inspection-message">Recorded UID · <code>{ref.uid || 'Unknown'}</code></p>
        <ReadNotice state={claim} resource="current claim" />
        {status === 'match' && <ObjectLink kind="PersistentVolumeClaim" item={claim.value}>Inspect matching claim</ObjectLink>}
        {status === 'replaced' && <p className="inspection-message warning">The current claim has a different UID · {claim.value.metadata.uid}. The recorded reference belongs to a different object.</p>}
        {claim.value && status === 'unknown' && <p className="inspection-message warning">The claim identity could not be verified.</p>}
    </section>;
}

export function VolumesByPhase({ read }: Group) {
    const volumes = useRelated<any[]>('filtered volumes', true, read);
    const groups = new Map<string, any[]>();
    for (const volume of volumes.value || []) {
        const phase = volume.status?.phase || 'Unknown';
        const items = groups.get(phase) || [];
        items.push(volume);
        groups.set(phase, items);
    }
    return <>
        <ReadNotice state={volumes} resource="volumes" />
        {volumes.value && !groups.size && <p className="inspection-message">No matching volumes.</p>}
        {[...groups].sort(([a], [b]) => Number(b === 'Released') - Number(a === 'Released') || a.localeCompare(b)).map(([phase, items]) =>
            <section className="inspection-card" key={phase}>
                <h3>{phase} · {items.length}</h3>
                <ResultTable rows={items} title={phase + ' volumes'} headers={['Volume', 'Capacity', 'Reclaim', 'Recorded claim · UID']}
                    render={v => {
                        const ref = v.spec?.claimRef;
                        return <tr key={v.metadata.uid}>
                            <td><ObjectLink kind="PersistentVolume" item={v} /></td>
                            <td>{v.spec?.capacity?.storage || '—'}</td><td>{v.spec?.persistentVolumeReclaimPolicy || '—'}</td>
                            <td>{ref ? <>{ref.namespace}/{ref.name}<p className="inspection-message">{ref.uid || 'UID unknown'}</p></> : 'Unclaimed'}</td>
                        </tr>;
                    }} />
            </section>)}
    </>;
}

export function ClassDefaults({ view, items, visible }: { view: boolean; items?: any[]; visible: boolean }) {
    const result = useRelated<any[]>('cluster defaults', view && visible, () => ListStorageClasses(''));
    const defaults = (view ? result.value || [] : items || []).filter(isDefaultStorageClass);
    if (!defaults.length) return null;
    return <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className={defaults.length > 1 ? 'inspection-warning' : 'text-gray-400'}>{defaults.length > 1 ? 'Multiple defaults' : 'Default'}</span>
        {defaults.map(c => <ObjectLink kind="StorageClass" key={c.metadata.uid} item={c} />)}
    </div>;
}

export function CompareClasses({ read }: Group) {
    const classes = useRelated<any[]>('filtered classes', true, read);
    const rows = [...(classes.value || [])].sort((a, b) =>
        Number(isDefaultStorageClass(b)) - Number(isDefaultStorageClass(a)) || a.metadata.name.localeCompare(b.metadata.name));
    const [chosen, choose] = useState<string[]>([]);
    const pair = [0, 1].map(i => rows.find(c => c.metadata.uid === chosen[i]) || rows[i]);
    return <section className="inspection-card">
        <ReadNotice state={classes} resource="storage classes" />
        <h3>Compare provisioning settings</h3>
        {classes.value && rows.length < 2 && <p className="inspection-message">Include at least two storage classes in the list to compare.</p>}
        {rows.length >= 2 && <>
            <div className="inspection-line">
                {pair.map((item, i) => <label key={i}>
                    {i ? 'Compare with' : 'Base class'}
                    <select className="data-field" value={item.metadata.uid} onChange={e => {
                        const id = e.target.value;
                        choose(pair.map((c, j) => j === i ? id : c.metadata.uid === id ? item.metadata.uid : c.metadata.uid));
                    }}>
                        {rows.map(c => <option value={c.metadata.uid} key={c.metadata.uid}>{c.metadata.name}{isDefaultStorageClass(c) && ' (default)'}</option>)}
                    </select>
                </label>)}
            </div>
            <FieldChanges left={pair[0].metadata.name} right={pair[1].metadata.name}
                before={classSettings(pair[0])} after={classSettings(pair[1])} />
        </>}
    </section>;
}

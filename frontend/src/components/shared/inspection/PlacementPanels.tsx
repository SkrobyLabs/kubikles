import React, { useMemo, useState } from 'react';
import { ListEvents, ListNodes, ListPods, ListPVCs } from 'wailsjs/go/app/App';
import { ObjectLink } from './ObjectLink';
import { ReadNotice, useRelated } from './related';
import { PodReferences } from './PodReferences';
import { EventEntries, RelatedEvents } from './EventTrail';
import { eventsFor } from './events';
import { belongsTo } from './observations';
import { daemonPlacement, ordinalSlots, pinnedNode } from './placement';

function useOwnedPods(kind: string, item: any) {
    const meta = item.metadata;
    return useRelated<any[]>([kind, meta.namespace, meta.uid || meta.name, meta.resourceVersion].join('/'), !!meta.namespace,
        async () => ((await ListPods('', meta.namespace)) || []).filter((p: any) => belongsTo(p, item, kind)));
}

const PAGE = 32;
export function StatefulPlacement({ set }: { set: any }) {
    const { namespace, uid, name } = set.metadata;
    const pods = useOwnedPods('StatefulSet', set);
    const hasClaims = !!set.spec?.volumeClaimTemplates?.length;
    const claims = useRelated<any[]>(`claims/${namespace}/${uid || name}`, hasClaims, () => ListPVCs('', namespace));
    const [offset, setOffset] = useState(0);
    const [active, setActive] = useState('');
    const { start, total, slots } = useMemo(() => ordinalSlots(set, pods.value, claims.value, offset, PAGE),
        [set, pods.value, claims.value, offset]);
    const selected = slots.find(slot => slot.name === active);
    const events = useRelated<any[]>('slot/' + namespace + '/' + active, !!selected, () => ListEvents('', namespace));
    const update = set.status?.updateRevision;
    const page = (n: number) => { setActive(''); setOffset(n); };

    return <section className="inspection-card" aria-label="Ordinal placement">
        <div className="inspection-line">
            <h3>Ordinals · {total ? `${start}–${start + total - 1}` : 'Scaled to zero'}</h3>
            <button className="inspection-link" onClick={() => { pods.reload(); claims.reload(); events.reload(); }}>Refresh placement</button>
        </div>
        <p className="inspection-message">Current {set.status?.currentRevision || 'unknown'} · Update {update || 'unknown'}</p>
        <ReadNotice state={pods} resource="owned pods" />
        <ReadNotice state={claims} resource="persistent volume claims" />
        {total > 0 && <div className="inspection-table">
            <table aria-label="Pods by ordinal"><thead><tr>
                <th>Slot</th><th>Pod</th><th>Ready state</th><th>Claim binding</th><th>Revision</th>
            </tr></thead>
            <tbody>{slots.map(slot => <tr key={slot.name} data-highlight={slot.name === active}>
                <td><button className="inspection-link" aria-expanded={slot.name === active}
                    onClick={() => setActive(slot.name === active ? '' : slot.name)}>Slot {slot.ordinal}</button></td>
                <td>{slot.pod ? <ObjectLink kind="Pod" item={slot.pod} /> : slot.name}</td>
                <td className={slot.state === 'Ready' ? 'inspection-good' : 'inspection-warning'}>{slot.state}</td>
                <td>{slot.volumes.length ? slot.volumes.map(v => <div key={v.name} title={v.name}>
                    {v.claim?.status?.phase || (claims.value ? 'Not found' : 'Unknown')}
                </div>) : 'No templates'}</td>
                <td className={slot.revision && update && slot.revision !== update ? 'inspection-warning' : ''}>{slot.revision || '—'}</td>
            </tr>)}</tbody></table>
        </div>}
        {(offset > 0 || total > PAGE) && <div className="inspection-line">
            <button className="workspace-control" disabled={!offset} onClick={() => page(Math.max(0, offset - PAGE))}>Earlier slots</button>
            <button className="workspace-control" disabled={offset + PAGE >= total} onClick={() => page(offset + PAGE)}>Later slots</button>
        </div>}
        {selected && <div className="inspection-stack mt-3">
            <h3>Slot {selected.ordinal} · {selected.state}</h3>
            {selected.pod && <PodReferences pods={[selected.pod]} />}
            {selected.volumes.map(v => <div key={v.name}>
                {v.claim ? <ObjectLink item={v.claim} kind="PersistentVolumeClaim" /> : v.name}
                {' · '}{v.reported ? 'Mounted reference' : 'Expected from template'} · {v.claim?.status?.phase || (claims.value ? 'Not found' : 'Unverified')}
                {v.claim?.spec?.volumeName && <> · <ObjectLink kind="PersistentVolume" name={v.claim.spec.volumeName} /></>}
            </div>)}
            <h3>Pod and binding events</h3>
            <ReadNotice state={events} resource="placement events" />
            {events.value && <EventEntries events={[
                ...eventsFor(events.value, 'Pod', selected.pod || { metadata: { namespace, name: selected.name } }),
                ...selected.volumes.flatMap(v => eventsFor(events.value!, 'PersistentVolumeClaim', v.claim || { metadata: { namespace, name: v.name } })),
            ]} />}
            {(!selected.pod || selected.volumes.some(v => !v.claim)) &&
                <p className="inspection-message">For missing objects, events match by name only and may refer to an earlier instance.</p>}
        </div>}
    </section>;
}

export function DaemonCoverage({ daemon }: { daemon: any }) {
    const pods = useOwnedPods('DaemonSet', daemon);
    const nodes = useRelated<any[]>('nodes/' + daemon.metadata.uid, true, () => ListNodes(''));
    const [selected, setSelected] = useState('');
    const [filter, setFilter] = useState('');
    const [term, setTerm] = useState('');
    const [limit, setLimit] = useState(80);
    const spec = daemon.spec?.template?.spec;
    const { rows, unattached } = useMemo(() => {
        const placements = new Map<string, any[]>();
        const unattached = [];
        const visible = new Set((nodes.value || []).map(n => n.metadata.name));
        for (const pod of pods.value || []) {
            const target = pinnedNode(pod);
            if (!target || !visible.has(target)) { unattached.push(pod); continue; }
            if (!placements.has(target)) placements.set(target, []);
            placements.get(target)!.push(pod);
        }
        const rows = (nodes.value || []).map(node => {
            const name: string = node.metadata.name;
            const assigned = placements.get(name) || [];
            return { node, name, assigned, ...daemonPlacement(node, pods.value ? assigned : undefined, spec) };
        });
        return { rows, unattached };
    }, [spec, pods.value, nodes.value]);
    const filtered = rows.filter(row => (!filter || row.state === filter) && row.name.includes(term.trim().toLowerCase()));
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(row.state, (counts.get(row.state) || 0) + 1);
    const active = filtered.find(row => selected === row.name);
    return <section className="inspection-card" aria-label="DaemonSet coverage">
        <div className="inspection-line">
            <h3>Placement · {rows.length} visible nodes</h3>
            <button className="inspection-link" onClick={() => { nodes.reload(); pods.reload(); }}>Refresh coverage</button>
        </div>
        <p className="inspection-message">Readiness is per pod. Only hard name, selector and affinity mismatches establish ineligibility. Taints, admission and available capacity require separate checks.</p>
        <ReadNotice resource="nodes" state={nodes} />
        <ReadNotice resource="DaemonSet pods" state={pods} />
        <div className="inspection-line">
            <input aria-label="Find node placement" className="workspace-filter" placeholder="Find a node…" type="search" value={term} onChange={e => setTerm(e.target.value)} />
            {['Unavailable', 'Unscheduled', 'Unknown', 'Ineligible', 'Ready'].map(state => <button key={state}
                className="workspace-control" aria-pressed={state === filter} onClick={() => { setFilter(state === filter ? '' : state); setLimit(80); }}>
                {state} · {counts.get(state) || 0}</button>)}
        </div>
        <div className="inspection-grid">
            {filtered.slice(0, limit).map(row => <button type="button" className="placement-cell" key={row.name} data-state={row.state}
                title={row.reason} aria-pressed={row.name === selected} onClick={() => setSelected(selected === row.name ? '' : row.name)}>
                <strong>{row.name}</strong>{row.state}
            </button>)}
        </div>
        {filtered.length > limit && <button className="inspection-link" onClick={() => setLimit(n => n + 80)}>More nodes</button>}
        {active && <div key={active.name} className="mt-3">
            <ObjectLink kind="Node" item={active.node} /> · {active.reason}
            <PodReferences pods={active.assigned} empty="No pod assigned to this node." />
            {active.assigned.map(pod => <div className="mt-2" key={pod.metadata.uid}>
                {pod.metadata.name} · {pod.status?.conditions?.find((c: any) => c.type === 'PodScheduled')?.message || pod.status?.reason || 'No scheduling message'}
                <RelatedEvents kind="Pod" item={pod} />
            </div>)}
            <details className="mt-2">
                <summary className="inspection-summary">Selector, required affinity, node labels and taints</summary>
                <pre className="text-xs whitespace-pre-wrap">{JSON.stringify({ selector: spec?.nodeSelector || {},
                    required: spec?.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution,
                    labels: active.node.metadata.labels || {}, taints: active.node.spec?.taints || [] }, null, 2)}</pre>
            </details>
        </div>}
        {!!unattached.length && <div className="mt-3"><h3>Pods without a visible target</h3><PodReferences pods={unattached} /></div>}
        <RelatedEvents kind="DaemonSet" item={daemon} />
    </section>;
}

import React, { useState } from 'react';
import { ListNamespaces, ListPods } from 'wailsjs/go/app/App';
import { selectorSummary } from './policy';
import { labelsMatch } from './placement';
import { PodReferences } from './PodReferences';
import { ObjectLink } from './ObjectLink';
import { ReadNotice, useRelated } from './related';

function Peer({ peer, namespace, localPods, stale }: { peer: any; namespace: string; localPods?: any[]; stale: boolean }) {
    const [open, setOpen] = useState(false);
    const nsSelector = peer.namespaceSelector;
    const [selected, choose] = useState('');
    const [filter, search] = useState('');
    const namespaces = useRelated<any[]>('network-namespaces', !!nsSelector && open && !stale, () => ListNamespaces(''));
    const matches = namespaces.value?.filter(n => labelsMatch(n.metadata?.labels, nsSelector));
    const active = nsSelector ? matches?.find(n => n.metadata.name === selected)?.metadata.name : namespace;
    const remote = useRelated<any[]>('network-peer/' + active, !!active && active !== namespace && open && !stale,
        () => ListPods('', active));
    if (peer.ipBlock) return <div className="inspection-message">
        CIDR · <code>{peer.ipBlock.cidr}</code>
        {peer.ipBlock.except?.length > 0 && <p>Except {peer.ipBlock.except.join(', ')}</p>}
    </div>;
    if (!nsSelector && !peer.podSelector) return <p className="inspection-message">Any peer</p>;
    const pods = (active === namespace ? localPods : remote.value)?.filter(p => p.metadata?.namespace === active &&
        labelsMatch(p.metadata?.labels, peer.podSelector ?? {}));
    return <div className="py-1">
        <button className="inspection-link" disabled={stale} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? '▾' : '▸'} {nsSelector ? 'Namespaces · ' + selectorSummary(nsSelector, '', 'All') : namespace}
            <span className="block">Pods · {selectorSummary(peer.podSelector ?? {}, '', 'All in matching namespaces')}</span>
        </button>
        {open && <>
            <ReadNotice state={namespaces} resource="namespaces for this selector" />
            {matches && <>
                {matches.length > 8 && <input type="search" className="workspace-filter" aria-label="Find peer namespace"
                    placeholder="Filter namespaces" value={filter} onChange={e => search(e.target.value)} />}
                <p className="inspection-message">{matches.length} matching namespaces · select one to inspect pods</p>
                <div className="flex flex-wrap gap-2 max-h-32 overflow-auto">
                    {matches.filter(n => n.metadata.name.includes(filter)).map(n =>
                        <button className="workspace-control" key={n.metadata.name} aria-pressed={active === n.metadata.name}
                            onClick={() => choose(n.metadata.name)}>{n.metadata.name}</button>)}
                </div>
            </>}
            <ReadNotice state={remote} resource={'pods in ' + active} />
            {pods && <div className="inspection-message">
                <p>{pods.length} matching pods · {active}</p>
                <div className="flex flex-wrap gap-2 max-h-40 overflow-auto">{pods.map(p =>
                    <ObjectLink key={p.metadata.uid} kind="Pod" item={p} />)}</div>
            </div>}
            {active === namespace && !localPods && <p className="inspection-message">Local pod inventory unavailable.</p>}
        </>}
    </div>;
}

export default function PolicyPeers({ item, stale }: { item: any; stale: boolean }) {
    const { spec, metadata: { namespace, uid } } = item;
    const local = useRelated<any[]>('policy-selected/' + uid, !stale && !!namespace, () => ListPods('', namespace));
    const selected = local.value?.filter(p => p.metadata.namespace === namespace && labelsMatch(p.metadata.labels, spec.podSelector ?? {}));
    const types = spec.policyTypes ?? ['Ingress', ...(spec.egress?.length ? ['Egress'] : [])];
    const lane = (name: 'Ingress' | 'Egress') => {
        const isIn = name === 'Ingress';
        const rules = (isIn ? spec.ingress : spec.egress) ?? [];
        return <section className="inspection-card min-w-0">
            <h3>{isIn ? 'Ingress →' : '→ Egress'} · {rules.length}</h3>
            {!types.includes(name) ? <p className="inspection-message">Outside this policy</p> :
                !rules.length ? <p className="inspection-message warning">No traffic allowed by this policy in this direction.</p> :
                rules.map((rule: any, i: number) => {
                    const peers = isIn ? rule.from : rule.to;
                    return <div key={i} className="border-t border-border mt-2 pt-2 text-xs">
                        <strong>Rule {i + 1}</strong>
                        <p className="inspection-message">{rule.ports?.map((p: any) =>
                            (p.port ?? 'All') + (p.endPort ? '–' + p.endPort : '') + '/' + (p.protocol || 'TCP')).join(', ') || 'All ports'}</p>
                        {peers?.length ? peers.map((peer: any, j: number) =>
                            <Peer key={j} peer={peer} namespace={namespace} localPods={local.value} stale={stale} />) : 'Any peer'}
                    </div>;
                })}
        </section>;
    };
    return <>
        <p className="inspection-message">Selector matches only. Other policies can also allow traffic. Enforcement is unverified.</p>
        <div className="policy-lanes">
            {lane('Ingress')}
            <section className="inspection-card min-w-0">
                <h3>Selected pods {selected && '· ' + selected.length}</h3>
                <p className="inspection-message">{namespace} · {selectorSummary(spec.podSelector ?? {})}</p>
                <ReadNotice state={local} resource={'pods in ' + namespace} />
                {selected && <PodReferences pods={selected} />}
            </section>
            {lane('Egress')}
        </div>
    </>;
}

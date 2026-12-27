import React, { useMemo, useState } from 'react';
import { ListIngresses, ListServices, ListEndpointSlices, ListPods, ListNodes } from 'wailsjs/go/app/App';
import { ObjectLink } from './ObjectLink';
import { useRelated, ReadNotice } from './related';
import { traceBranches, type RouteBranch } from './network';

export function RouteMap({ kind, namespace, name }: { kind: string; namespace: string; name: string }) {
    const ingress = useRelated<any[]>('routes/ingress/' + namespace, true, () => ListIngresses('', namespace));
    const services = useRelated<any[]>('routes/services/' + namespace, true, () => ListServices('', namespace));
    const slices = useRelated<any[]>('routes/slices/' + namespace, true, () => ListEndpointSlices('', namespace));
    const pods = useRelated<any[]>('routes/pods/' + namespace, true, () => ListPods('', namespace));
    const nodes = useRelated<any[]>('routes/nodes', true, () => ListNodes(''));
    const reads = { Ingress: ingress, Service: services, EndpointSlice: slices, Pod: pods, Node: nodes };
    const [query, search] = useState('');
    const [limit, setLimit] = useState(30);
    const [showAll, all] = useState(false);
    const [fields, showFields] = useState(true);
    const loading = Object.values(reads).some(r => r.loading);
    const branches = useMemo(() => {
        if (loading) return [];
        const lookup = Object.fromEntries(Object.entries(reads).map(([type, read]) =>
            [type, read.value?.filter(i => type === 'Node' || i.metadata.namespace === namespace)]));
        const denied = new Set(Object.keys(reads).filter(t => reads[t as keyof RouteBranch].denied));
        return traceBranches(kind, name, namespace, lookup, denied);
    }, [kind, namespace, name, loading, ingress.value, services.value, slices.value, pods.value, nodes.value,
        ingress.denied, services.denied, slices.denied, pods.denied, nodes.denied]);
    const filtered = branches.filter(b => !query || Object.values(b).some(p =>
        [p.item?.metadata?.name, p.note, p.name, p.field].some(s => s?.toLowerCase().includes(query.toLowerCase()))));
    const keys = new Set<string>();
    const primary = filtered.filter(b => {
        if (kind === 'pod' && b.Pod.name !== name) return false;
        if (kind === 'endpointslice' && b.EndpointSlice.item?.metadata.name !== name) return false;
        const key = [b.Ingress.item?.metadata.uid, b.Ingress.field, b.Service.name, b.EndpointSlice.item?.metadata.uid].join('/');
        if (keys.has(key)) return false;
        keys.add(key);
        return true;
    });
    const rows = showAll || query ? filtered : primary;
    return <div className="min-h-0 flex-1 overflow-auto p-4">
        <div className="inspection-line">
            <input type="search" className="workspace-filter" aria-label="Filter routes" placeholder="Filter routes…" value={query} onChange={e => search(e.target.value)} />
            <button className="workspace-control" aria-pressed={fields} onClick={() => showFields(!fields)}>Source fields</button>
            {!query && filtered.length > primary.length && <button className="workspace-control" aria-expanded={showAll} onClick={() => all(!showAll)}>
                {showAll ? 'Collapse siblings' : 'Expand siblings · ' + (filtered.length - primary.length)}</button>}
        </div>
        {Object.entries(reads).map(([type, read]) => read.error && <ReadNotice key={type} state={read} resource={type} />)}
        {loading ? <p className="inspection-message" role="status">Resolving routes…</p> : !rows.length ?
            <p className="inspection-message">No visible matching routes. Check lookup errors or switch to the graph for other relationships.</p> : <>
                <p className="inspection-message">Showing {Math.min(rows.length, limit)} of {filtered.length} branches. Links follow reported references. Reachability is unverified.</p>
                <div className="inspection-table"><table aria-label="Route dependencies" className="table-fixed min-w-[680px]">
                    <thead><tr>{Object.keys(reads).map(kind => <th key={kind}>{kind}</th>)}</tr></thead>
                    <tbody>{rows.slice(0, limit).map((branch, i) => <tr key={i}>
                        {Object.entries(branch).map(([type, p]) => <td className="wrap align-top" key={type}>
                            {p.item ? <ObjectLink kind={type} item={p.item} /> : p.name || '—'}
                            {p.note && <div className={p.item ? '' : 'inspection-warning'}>{p.note}</div>}
                            {fields && p.field && (p.item || p.name) && <code className="inspection-message">{p.field}</code>}
                        </td>)}
                    </tr>)}</tbody>
                </table></div>
                {limit < rows.length && <button className="inspection-link mt-2" onClick={() => setLimit(n => n + 60)}>More branches</button>}
            </>}
    </div>;
}

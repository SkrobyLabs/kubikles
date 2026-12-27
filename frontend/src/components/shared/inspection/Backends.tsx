import React, { useState } from 'react';
import { ListEndpointSlices, ListPods } from 'wailsjs/go/app/App';
import { endpointGroups, endpointsByPort, slicesFor } from './network';
import { ObjectLink } from './ObjectLink';
import { ReadNotice, useRelated } from './related';
import { PodReferences } from './PodReferences';
import { labelsMatch } from './placement';
import { selectorSummary } from './policy';

function Target({ refTo, ns, stale }: { refTo: any; ns: string; stale?: boolean }) {
    if (!refTo?.name) return <span className="inspection-message">No target reference</span>;
    return stale ? <span>{refTo.kind} / {refTo.name}</span> :
        <ObjectLink kind={refTo.kind} name={refTo.name} namespace={refTo.kind === 'Node' ? undefined : refTo.namespace || ns}
            uid={refTo.uid}>{refTo.kind} / {refTo.name}</ObjectLink>;
}

export function portText(ports?: any[]) {
    return ports?.map(p => (p.name ? p.name + ' · ' : '') + (p.port ?? 'All') + '/' + (p.protocol || 'TCP')).join(', ') || '—';
}

function flag(value?: boolean) { return value == null ? 'Unknown' : value ? 'Yes' : 'No'; }

function Group({ entry, expanded, single, stale }: {
    entry: ReturnType<typeof endpointGroups>[number]; expanded: boolean; single?: boolean; stale?: boolean;
}) {
    const [limit, setLimit] = useState(30);
    const [open, setOpen] = useState(expanded);
    const ready = entry.rows.filter(r => r.endpoint?.conditions?.ready === true).length;
    const count = entry.rows.filter(r => r.endpoint).length;
    return <div className="py-1">
        <button className="inspection-link" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? '▾' : '▸'} {entry.label} · {ready} / {count} ready
        </button>
        {open && <>
            <div className="inspection-table mt-2"><table aria-label={entry.label}>
                <thead><tr><th>Address</th><th>Ready</th><th>Serving</th><th>Terminating</th>{!single && <th>Slice</th>}<th>Target</th></tr></thead>
                <tbody>{entry.rows.slice(0, limit).map(({ slice, endpoint: ep, index }) => {
                    const conditions = ep?.conditions;
                    return <tr key={slice.metadata.uid + '/' + index}>
                        <td className="wrap">{ep ? <details>
                            <summary className="cursor-pointer text-primary">{ep.addresses?.join(', ') || 'No addresses'}</summary>
                            <div className="inspection-message">
                                <p>Source · endpoints[{index}]</p>
                                <p>Ports · {portText(slice.ports)}</p>
                                <p>Hostname · {ep.hostname || '—'}</p>
                                <p>Node · {ep.nodeName && !stale ? <ObjectLink kind="Node" name={ep.nodeName} /> : ep.nodeName || '—'}</p>
                                <p>Hint zones · {ep.hints?.forZones?.map((z: any) => z.name).join(', ') || '—'}</p>
                            </div>
                        </details> : 'Empty slice'}</td>
                        <td className={conditions?.ready === false ? 'inspection-warning' : ''}>{flag(conditions?.ready)}</td>
                        <td>{flag(conditions?.serving)}</td>
                        <td className={conditions?.terminating ? 'inspection-warning' : ''}>{flag(conditions?.terminating)}</td>
                        {!single && <td className="wrap"><ObjectLink kind="EndpointSlice" item={slice} /></td>}
                        <td className="wrap"><Target refTo={ep?.targetRef} ns={slice.metadata.namespace} stale={stale} /></td>
                    </tr>;
                })}</tbody>
            </table></div>
            {entry.rows.length > limit && <button className="inspection-link" onClick={() => setLimit(n => n + 50)}>More endpoints</button>}
        </>}
    </div>;
}

export function SliceGroups({ slices, single = false, stale = false }: { slices: any[]; single?: boolean; stale?: boolean }) {
    const [filter, setFilter] = useState('');
    const groups = endpointGroups(slices);
    const term = filter.trim().toLowerCase();
    const shown = groups.filter(g => !term || g.label.toLowerCase().includes(term) || g.rows.some(({ slice, endpoint }) =>
        [slice.metadata.name, endpoint?.targetRef?.name, endpoint?.nodeName, ...endpoint?.addresses || []]
            .some(name => name?.toLowerCase().includes(term))));
    return <section className="inspection-card">
        <div className="inspection-line"><h3>Service · family · zone</h3>
            {!single && <input className="workspace-filter" type="search" aria-label="Find endpoint group"
                placeholder="Service, zone, slice or address" value={filter} onChange={e => setFilter(e.target.value)} />}
        </div>
        <p className="inspection-message">Counts use reported entries. Unknown means the condition was omitted. Addresses can occur on multiple slices.</p>
        {shown.map(entry => <Group key={entry.label} entry={entry} expanded={single || shown.length <= 4} single={single} stale={stale} />)}
        {!shown.length && <p className="inspection-message">No matching slices.</p>}
    </section>;
}

export function SliceIndex({ read }: { read: () => Promise<any[]> }) {
    const slices = useRelated('slice-index', true, read);
    return <><ReadNotice state={slices} resource="EndpointSlices" />{slices.value && <SliceGroups slices={slices.value} />}</>;
}

export function ServiceBackends({ service }: { service: any }) {
    const m = service.metadata, spec = service.spec ?? {};
    const external = spec.type === 'ExternalName';
    const read = useRelated<any[]>('service-backends/' + m.uid, !external && !!m.namespace, () => ListEndpointSlices('', m.namespace));
    const slices = read.value && slicesFor(read.value, service);
    const [expanded, expand] = useState(false);
    const selector = spec.selector && Object.keys(spec.selector).length ? { matchLabels: spec.selector } : undefined;
    const [inspect, setInspect] = useState(false);
    const ports = (spec.ports || []).map((port: any) => ({ port, stats: slices && endpointsByPort(slices, port) }));
    const zero = !!slices && (!slices.length || ports.some((p: any) => p.stats?.ready === 0));
    const [hidden, setHidden] = useState(false);
    const show = !!selector && (inspect || (zero && !hidden));
    const pods = useRelated<any[]>('service-pods/' + m.uid, show && !external && !!m.namespace, () => ListPods('', m.namespace));
    if (external) return <p className="inspection-message">External name · {spec.externalName} · no pod selector or managed endpoints expected.</p>;
    return <>
        <section className="inspection-card">
            <div className="inspection-line"><h3>Backend readiness</h3>
                {slices && <button className="inspection-link" aria-expanded={expanded} onClick={() => expand(!expanded)}>
                    {expanded ? 'Hide' : 'Inspect'} slices · {slices.length}</button>}
            </div>
            <ReadNotice state={read} resource="EndpointSlices" />
            <div className="inspection-table"><table aria-label="Service port readiness">
                <thead><tr><th>Port</th><th>Target</th><th>Ready / entries</th><th>Unknown</th></tr></thead>
                <tbody>{ports.map(({ port, stats }: any, i: number) => <tr key={i}>
                    <td className="wrap">{portText([port])}</td><td>{port.targetPort || port.port}</td>
                    <td className={stats?.ready === 0 ? 'inspection-warning' : ''}>{stats ? stats.ready + ' / ' + stats.endpoints.length : 'Unavailable'}</td>
                    <td>{stats?.unknown ?? '—'}</td>
                </tr>)}</tbody>
            </table></div>
            <p className="inspection-message">Selector · {selectorSummary(selector, 'None · backends may be managed separately')}</p>
            {spec.publishNotReadyAddresses && <p className="inspection-message warning">This Service publishes unready addresses. Check pod conditions.</p>}
            {selector && <button className="inspection-link" aria-expanded={show} onClick={() => { setInspect(!show); setHidden(show); }}>
                {show ? 'Hide selector matches' : 'Inspect selector matches'}</button>}
            <ReadNotice state={pods} resource="pods" />
            {pods.value && <PodReferences pods={pods.value.filter(p => p.metadata?.namespace === m.namespace && labelsMatch(p.metadata?.labels, selector))}
                extraTitle="Ready condition" extra={pod => {
                    const cond = pod.status?.conditions?.find((c: any) => c.type === 'Ready');
                    return <span title={cond?.message}>{cond?.reason || cond?.status || 'Not reported'}</span>;
                }} />}
        </section>
        {expanded && slices && <SliceGroups slices={slices} />}
    </>;
}

export function LegacyAddresses({ item, stale }: { item: any; stale: boolean }) {
    const m = item.metadata;
    const truncated = m.annotations?.['endpoints.kubernetes.io/over-capacity'] === 'truncated';
    const [show, setShow] = useState(false);
    const read = useRelated<any[]>('more-slices/' + m.uid, show && !stale && !!m.namespace, () => ListEndpointSlices('', m.namespace));
    return <>
        <section className="inspection-card">
            <div className="inspection-line">
                <h3>Backend addresses</h3>
                {!stale && <button className="workspace-control" aria-expanded={show} onClick={() => setShow(!show)}>
                    {show ? 'Hide EndpointSlices' : 'Follow EndpointSlices'}</button>}
            </div>
            {truncated && <p className="inspection-message warning">Truncated by Kubernetes. Use EndpointSlices for the complete set of backends.</p>}
            <ReadNotice state={read} resource="EndpointSlices" />
            {read.value && <SliceGroups slices={slicesFor(read.value, { metadata: { name: m.name, namespace: m.namespace } })} />}
            {['addresses', 'notReadyAddresses'].map(key => {
                const rows = (item.subsets || []).flatMap((s: any, i: number) =>
                    (s[key] || []).map((address: any) => ({ address, ports: s.ports, subset: i })));
                const label = key === 'addresses' ? 'Ready' : 'Not ready';
                return <React.Fragment key={key}>
                    <div className="inspection-line"><h3>{label} · {rows.length}</h3></div>
                    {!!rows.length && <div className="inspection-table" role="region" tabIndex={0} aria-label={label + ' addresses'}>
                        <table aria-label={label + ' addresses'}>
                        <thead><tr><th>Address</th><th>Ports</th><th>Target</th><th>Node</th></tr></thead>
                        <tbody>{rows.map(({ address: a, ports, subset }: any, i: number) => <tr key={i}>
                            <td title={'Subset ' + subset} className="wrap">{a.ip} {a.hostname}</td>
                            <td className="wrap">{portText(ports)}</td>
                            <td className="wrap"><Target refTo={a.targetRef} ns={m.namespace} stale={stale} /></td>
                            <td>{a.nodeName && !stale ? <ObjectLink kind="Node" name={a.nodeName} /> : a.nodeName || '—'}</td>
                        </tr>)}</tbody>
                    </table></div>}
                </React.Fragment>;
            })}
        </section>
    </>;
}

export function BackendInventory({ read, namespaces }: { read: () => Promise<any[]>; namespaces: string[] }) {
    const [empty, onlyEmpty] = useState(false);
    const [limit, setLimit] = useState(50);
    const result = useRelated('backend-inventory', true, async () => {
        const services = await read();
        const index = new Map<string, any[]>();
        const errors = new Map<string, string>();
        const scope = namespaces.includes('*') ? [''] : [...new Set<string>(services.map(s => s.metadata.namespace))];
        for (const ns of scope) {
            try {
                for (const slice of await ListEndpointSlices('', ns) || []) {
                    const key = slice.metadata?.namespace + '/' + slice.metadata?.labels?.['kubernetes.io/service-name'];
                    if (!index.has(key)) index.set(key, []);
                    index.get(key)!.push(slice);
                }
            } catch (err) {
                errors.set(ns, /forbidden|denied|unauthorized/i.test(String(err)) ? 'Access denied' : 'Unavailable');
            }
        }
        return services.flatMap(service => {
            const { name, namespace } = service.metadata;
            const error = errors.get(namespace) || errors.get('');
            const candidates = slicesFor(index.get(namespace + '/' + name) || [], service);
            return (service.spec?.ports?.length ? service.spec.ports : [undefined]).map((port: any) => {
                const skip = service.spec?.type === 'ExternalName' ? 'External name' : !port ? 'No port' : error;
                return { service, port, skip, stats: skip ? null : endpointsByPort(candidates, port) };
            });
        });
    });
    const rows = result.value?.filter(r => !empty || r.stats?.ready === 0);
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Ports and EndpointSlices · {rows?.length ?? '—'}</h3>
            <button className="workspace-control" aria-pressed={empty} onClick={() => onlyEmpty(!empty)}>Zero ready</button>
        </div>
        <ReadNotice state={result} resource="services" />
        {result.value?.some(r => r.skip === 'Access denied' || r.skip === 'Unavailable') &&
            <p className="inspection-message warning">Some EndpointSlices could not be read. Unknown pools are excluded from Zero ready.</p>}
        {rows && <div className="inspection-table"><table aria-label="Service backends">
            <thead><tr><th>Namespace / Service</th><th>Port</th><th>Target</th><th>Ready / entries</th><th>Unknown</th></tr></thead>
            <tbody>{rows.slice(0, limit).map(({ service, port, skip, stats }, i) =>
                <tr key={i}><td className="wrap">{service.metadata.namespace} / <ObjectLink kind="Service" item={service} /></td>
                    <td>{port ? portText([port]) : '—'}</td><td>{port?.targetPort || port?.port || '—'}</td>
                    <td className={stats?.ready === 0 ? 'inspection-warning' : ''}>{skip || stats.ready + ' / ' + stats.endpoints.length}</td>
                    <td>{stats?.unknown ?? '—'}</td>
                </tr>)}</tbody>
        </table></div>}
        {rows && rows.length > limit && <button className="inspection-link mt-2" onClick={() => setLimit(n => n + 50)}>More ports</button>}
    </section>;
}

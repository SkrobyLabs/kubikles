import React, { useState } from 'react';
import { useUI } from '~/context';
import { crViewId } from '~/lib/links/kinds';
import { ReadNotice, useRelated } from './related';
import { ResultTable } from './ResultTable';

type Edit = { onEdit: (definition: any) => void };

function Versions({ definition, onEdit }: Edit & { definition: any }) {
    const { setActiveView } = useUI();
    const { spec } = definition;
    const versions: any[] = spec.versions || [];
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>{spec.names.kind} · {spec.scope}</h3>
            <button className="workspace-control" onClick={() => onEdit(definition)}>Edit YAML</button>
        </div>
        <p className="inspection-message">{definition.metadata.name}</p>
        <ResultTable rows={versions} headers={['Version', 'Served', 'Storage', 'Printer columns', 'Instances']}
            title={'Versions of ' + spec.names.kind}
            render={v => <tr key={v.name}>
                <th scope="row">{v.name}{v.deprecated && <span className="inspection-warning"> · Deprecated</span>}</th>
                <td>{v.served ? 'Yes' : 'No'}</td><td>{v.storage ? 'Storage' : '—'}</td>
                <td>{v.additionalPrinterColumns?.length || 0}</td>
                <td>{v.served ? <button className="inspection-link" onClick={() => setActiveView(crViewId({
                    group: spec.group, version: v.name, plural: spec.names.plural, kind: spec.names.kind, namespaced: spec.scope === 'Namespaced',
                }))}>Browse {v.name}</button> : 'Unavailable'}</td>
            </tr>} />
        {!!definition.status?.storedVersions?.length && <p className="inspection-message">Recorded stored versions · {definition.status.storedVersions.join(', ')}</p>}
    </section>;
}

export function DefinitionBrowser({ read, onEdit, single = false }: Edit & { read: () => Promise<any[]>; single?: boolean }) {
    const result = useRelated<any[]>('definitions', true, read);
    const [query, filter] = useState('');
    const groups = new Map<string, any[]>();
    for (const def of result.value || []) {
        const { group, names } = def.spec;
        if (![group, names.kind, names.plural].join(' ').toLowerCase().includes(query.trim().toLowerCase())) continue;
        const groupItems = groups.get(group) || [];
        groupItems.push(def);
        groups.set(group, groupItems);
    }
    if (single && result.value?.length) return <Versions onEdit={onEdit} definition={result.value[0]} />;
    return <>
        <ReadNotice state={result} resource="definitions" />
        {!single && <input className="workspace-filter mb-3" type="search" placeholder="Find a group or kind" aria-label="Find a group or kind"
            value={query} onChange={e => filter(e.target.value)} />}
        {!result.loading && !result.error && !groups.size && <p className="inspection-message">No matching definitions.</p>}
        {[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([group, defs]) =>
            <Group onEdit={onEdit} key={group} group={group} definitions={defs} expanded={groups.size === 1} />)}
    </>;
}

function Group({ group, definitions, expanded, onEdit }: Edit & { group: string; definitions: any[]; expanded: boolean }) {
    const [open, setOpen] = useState(expanded);
    return <details className="inspection-card" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
        <summary className="inspection-summary">{group} · {definitions.length}</summary>
        {open && definitions.map(item => <Versions onEdit={onEdit} key={item.metadata.uid} definition={item} />)}
    </details>;
}

export function Generation({ current, observed }: { current?: number; observed?: number }) {
    const known = Number.isFinite(current) && Number.isFinite(observed);
    const stale = known && observed! < current!;
    return <span className={stale ? 'inspection-warning' : ''}>
        Observed {Number.isFinite(observed) ? observed : '—'} · current {Number.isFinite(current) ? current : '—'}{known ? stale ? ' · Behind' : current === observed ? ' · Current' : ' · Mismatch' : ' · Unknown'}
    </span>;
}

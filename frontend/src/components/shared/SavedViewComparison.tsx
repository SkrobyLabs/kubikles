import React, { useEffect, useMemo, useState } from 'react';
import { TableVirtuoso } from 'react-virtuoso';
import { useK8s } from '~/context';
import type { SavedView } from '~/hooks/useSavedViews';
import { newViewId } from '~/hooks/useResourceView';
import type { ViewSpec } from '~/lib/views/protocol';
import type { ViewHandle } from '~/lib/views/viewClient';
import { createViewHandle } from '~/lib/views/viewClientFactory';
import { toColumnFilterSpecs } from '~/lib/views/viewColumns';
import { getRowSchema } from '~/lib/views/schema';
import { createFilter } from '~/utils/search';
import { namespaceSelection } from '~/utils/namespaceQuery';
import { restoreFilters, scopeLabel, viewFields } from './savedViewPresentation';
import { applyColumnFilters, sortItems } from './resourceListPipeline';

interface Props {
    view: SavedView;
    columns: any[];
    data: any[];
    spec: ViewSpec | null;
    context: string;
    namespaced: boolean;
    currentScope: string | string[];
    openedAt: number;
}

export default function SavedViewComparison({ view, columns, data, spec, context, namespaced, currentScope, openedAt }: Props) {
    const { currentContext } = useK8s();
    const active = currentContext === context;
    const fields = useMemo(() => viewFields(view, columns), [view, columns]);
    const scope = useMemo(() => namespaced ? namespaceSelection(view.namespace) : ['*'], [view, namespaced]);
    const filters = useMemo(() => restoreFilters(view), [view]);
    const [source, setSource] = useState<ViewHandle | null>(null);
    const [, setRevision] = useState(0);
    const [error, setError] = useState('');
    const snapshot = source?.getSnapshot();
    useEffect(() => {
        if (!spec || !active) return;
        // Do not borrow the source table's handle. Either query can change
        // independently, and closing the comparison must not stop the original.
        const copy = createViewHandle();
        const keys = new Set(getRowSchema(spec.type)?.columns.map(c => c.key) ?? columns.map(c => c.key));
        const projection = new Set(spec.columns);
        fields.forEach(c => { if (keys.has(c.key)) projection.add(c.key); });
        const detach = copy.subscribe(() => setRevision(n => n + 1));
        let live = true;
        setSource(copy);
        setError('');
        copy.open({
            ...spec, viewId: newViewId(), namespaces: scope, search: view.query || '', columns: [...projection],
            columnFilters: toColumnFilterSpecs(filters, keys), notifyOn: [],
            sort: view.sortConfig?.key ? { key: view.sortConfig.key, dir: view.sortConfig.direction } : { key: '', dir: '' },
        }).catch(reason => { if (live) setError(String(reason)); });
        copy.setRange(0, 50);
        return () => { live = false; detach(); copy.close(); };
    }, [active, spec, columns, fields, filters, scope, view]);

    const local = useMemo(() => {
        if (spec || !active) return [];
        const query = createFilter(view.resourceType, view.query || '');
        const scoped = data.filter(row => (scope.includes('*') || scope.includes(row.metadata?.namespace)) && query(row));
        const filtered = applyColumnFilters(scoped, columns, filters);
        return view.sortConfig?.key ? sortItems(filtered, columns, view.sortConfig) : filtered;
    }, [active, data, spec, view, columns, filters, scope]);

    const original = namespaceSelection(currentScope);
    const partial = namespaced && !spec && !original.includes('*') && scope.some(ns => !original.includes(ns));
    const count = spec ? snapshot?.filtered ?? 0 : local.length;
    const loading = !!spec && (!snapshot || ['idle', 'opening'].includes(snapshot.status));
    const problem = error || snapshot?.error;
    if (!active) return <p className="p-4">Return to {context} to compare this view.</p>;
    return <div className="comparison-sheet">
        <header>
            <h2>{view.name}</h2>
            <p>{scopeLabel(view, namespaced)} · {spec ? 'Independent query' : `Snapshot at ${new Date(openedAt).toLocaleTimeString()}`} · {count} rows</p>
            {view.query && <code>{view.query}</code>}
            {partial && <p className="text-amber-400" role="status">Partial result. This snapshot only includes {original.join(', ') || 'the loaded namespaces'}.</p>}
        </header>
        {problem ? <p role="alert" className="p-4">{problem}</p>
            : loading ? <p className="p-4">Opening the saved view…</p>
            : !count ? <p className="p-4">No matching resources in this scope.</p>
            : <TableVirtuoso totalCount={count} context={snapshot?.epoch} style={{ flex: 1, minHeight: 0 }}
                rangeChanged={({ startIndex, endIndex }) => source?.setRange(startIndex, endIndex + 1)}
                fixedHeaderContent={() => <tr>{fields.map(c => <th key={c.key}
                    style={{ minWidth: view.columnWidths?.[c.key] || 110 }}>{c.label}</th>)}</tr>}
                itemContent={i => {
                    const row = spec ? source?.rowAt(i) : local[i];
                    return fields.map(c => <td key={c.key}>{!row ? '…' : c.render ? c.render(row)
                        : String(row.cells?.[c.key] ?? row[c.key] ?? '—')}</td>);
                }} />}
    </div>;
}

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createLayoutStore, DEFAULT_LAYOUT, layoutKey, moveColumn, setColumn, visibleColumns,
    type LogLayout, type LogMode } from './logLayout';
import { createLogReader, sampleLogs, type FieldFilter, type LogEntry, type LogSources, type ReadLog } from './structuredLogs';

const layouts = createLayoutStore(() => window.localStorage);

interface DisplayOptions {
    context: string;
    namespace?: string;
    workload?: string;
    sources: LogSources;
    entries: LogEntry[];
    count: number;
    firstId: number;
    generation?: number;
    defaultWrap: boolean;
    defaultTime: boolean;
}

export function useLogDisplay({ context, namespace, workload, sources, entries, count, firstId, generation, defaultWrap, defaultTime }: DisplayOptions) {
    const baseKey = layoutKey(context);
    const overrideKey = namespace && workload ? layoutKey(context, namespace, workload) : null;
    const base = useSyncExternalStore(layouts.subscribe, () => layouts.get(baseKey)) ?? DEFAULT_LAYOUT;
    const override = useSyncExternalStore(layouts.subscribe, () => overrideKey ? layouts.get(overrideKey) : null);
    const layout = override ?? base;
    const read = useMemo(() => createLogReader(sources), [sources, context]);

    // The backing array grows in place. Freeze auto columns as batches arrive. The picker
    // takes a fresh sample on open and the inspector can promote fields from any row.
    const structured = layout.mode !== 'raw';
    const published = useRef({ entries, count });
    useLayoutEffect(() => { published.current = { entries, count }; }, [entries, count]);
    const sample = useMemo(() => sampleLogs(entries, count, read, structured ? undefined : 12),
        [generation ?? entries, count > 0, read, structured]);
    const view = useMemo(() => {
        const visible = visibleColumns(layout, sources, sample, defaultTime);
        // In Stacked, Message has a full line of its own. Preserve the preferred column order.
        const columns = layout.mode === 'stacked'
            ? [...visible.filter(c => c.key !== '@message'), ...visible.filter(c => c.key === '@message')]
            : visible;
        return {
            mode: layout.mode, read, sample, columns, visible, wrap: layout.wrap ?? defaultWrap,
            parsePrefixes: !!(sources.allPods || sources.allContainers),
            showTime: columns.some(c => c.key === '@time'),
        };
    }, [layout, sources, read, sample, defaultTime, defaultWrap]);

    const [selection, setSelection] = useState<{ entry: LogEntry; id: number; original: boolean } | null>(null);
    // A replacement can reuse an id. A prepend preserves both the id and the actual entry.
    // Merged snapshots may insert late arrivals ahead of the inspected line.
    const selected = useMemo(() => {
        if (!selection || entries[selection.id - firstId] === selection.entry) return selection;
        const index = entries.indexOf(selection.entry);
        return index < 0 ? null : { ...selection, id: firstId + index };
    }, [selection, entries, firstId, count, generation]);
    useEffect(() => { if (selection && !selected) setSelection(null); }, [selection, selected]);
    const inspect = useCallback((entry: LogEntry, id: number, original = false) => {
        setSelection(current => current?.entry === entry && current.original === original ? null : { entry, id, original });
    }, []);

    const [filter, setFilter] = useState<{ read: ReadLog; field: FieldFilter } | null>(null);
    const fieldFilter = filter?.read === read ? filter.field : null;

    // Keep toolbar, header and inspection props stable on an append. In particular, a
    // large expanded exception should not be rendered again on each streaming frame.
    return useMemo(() => {
        const save = (next: LogLayout | null) => layouts.set(override && overrideKey ? overrideKey : baseKey, next);
        return {
            view, layout, selected, inspect, context, fieldFilter,
            workload: overrideKey ? `${namespace}/${workload}` : null,
            separate: !!override,
            setSeparate: (active: boolean) => { if (overrideKey) layouts.set(overrideKey, active ? base : null); },
            reset: () => save(null),
            setMode: (mode: LogMode) => save({ ...layout, mode }),
            toggleWrap: () => save({ ...layout, wrap: !view.wrap }),
            toggleColumn: (key: string, reveal = false) => {
                const next = setColumn(layout, key, { visible: !view.columns.some(c => c.key === key) });
                save(reveal && layout.mode === 'raw' ? { ...next, mode: 'columns' } : next);
            },
            move: (from: string, to: string) => save(moveColumn(layout, from, to)),
            resize: (key: string, width?: number) => save(setColumn(layout, key, { width })),
            sampleFields: () => sampleLogs(published.current.entries, published.current.count, read),
            close: () => setSelection(null),
            filterBy: (field: FieldFilter | null) => {
                setFilter(field ? { read, field } : null);
                if (field) setSelection(null);
            },
        };
    }, [view, layout, selected, inspect, context, fieldFilter, base, override, baseKey, overrideKey, namespace, workload, read]);
}

export type LogDisplay = ReturnType<typeof useLogDisplay>;
export type LogView = LogDisplay['view'];

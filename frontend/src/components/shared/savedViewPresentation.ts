import { namespaceSelection } from '~/utils/namespaceQuery';
import type { SavedView, ViewConfig } from '~/hooks/useSavedViews';
import type { ColumnFiltersMap } from './resourceListPipeline';
import { defaultListOrder } from './resourceAttention';

export function viewFields(view: ViewConfig, columns: any[]) {
    const hidden = new Set(view.hiddenColumns);
    const order = new Map((view.columnOrder || []).map((k, i) => [k, i]));
    const fields = columns.filter(c => !c.isSelectionColumn && !c.isColumnSelector && !hidden.has(c.key));
    if (!order.size) return defaultListOrder(fields);
    return fields.sort((a, b) => (order.get(a.key) ?? Infinity) - (order.get(b.key) ?? Infinity));
}

export function missingNamespaces(view: ViewConfig, available?: string[]) {
    if (!available) return [];
    const known = new Set(available);
    return namespaceSelection(view.namespace).filter(n => n !== '*' && !known.has(n));
}

export function scopeLabel(view: ViewConfig, namespaced: boolean) {
    if (!namespaced) return 'Cluster scope';
    const scope = namespaceSelection(view.namespace);
    return scope.includes('*') ? 'All namespaces' : scope.join(', ') || 'No namespaces selected';
}

export function restoreFilters(view: SavedView): ColumnFiltersMap {
    return Object.fromEntries(Object.entries(view.columnFilters || {}).map(([key, filter]) => {
        const f = filter as any;
        return [key, f?.type === 'select' && Array.isArray(f.values) ? { ...f, values: new Set(f.values) } : f];
    }));
}

export function describeFilters(view: ViewConfig) {
    return Object.entries(view.columnFilters || {}).map(([field, item]) => {
        const f = item as any;
        const values = f?.values || f?.conditions || [f?.pattern ?? f];
        const text = Array.from(values, (v: any) => typeof v === 'object' ? `${v.operator ?? ''} ${v.value ?? ''}` : v)
            .join(f.logic === 'or' || f.type === 'select' ? ' or ' : ' and ');
        return `${field} · ${text}`;
    });
}

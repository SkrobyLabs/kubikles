import type { BottomTab } from '~/context/UIContext';
import type { ContextTab } from './contextTabs';
import { normalizeKind, parseCrView, viewForKind } from '~/lib/links/kinds';

export const startupTabsKey = 'kubikles.workspace.contextTabs';
export const startupPinsKey = 'kubikles.workspace.pins';

export function readStartup(key: string): unknown[] {
    try {
        const data = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(data) ? data : [];
    } catch { return []; }
}

export function storeStartup(key: string, rows: unknown[]) {
    try {
        if (rows.length) localStorage.setItem(key, JSON.stringify(rows));
        else localStorage.removeItem(key);
        return true;
    } catch { return false; }
}

export function startupTabs(rows: unknown[], contexts: string[], current: string, view: string) {
    const found = new Map<string, string>();
    for (const row of rows) {
        const item = row as Partial<ContextTab> | null;
        if (!item?.context || !contexts.includes(item.context) || found.has(item.context)) continue;
        found.set(item.context, typeof item.view === 'string' && item.view ? item.view : 'pods');
    }
    if (current) found.set(current, view);
    return Array.from(found, ([context, view]) => ({ context, view }));
}

type Reference = { context: string; kind: string; view: string; namespace?: string; name: string; uid?: string };

function reference(row: unknown, contexts: string[]): Reference | null {
    const item = row as Partial<Reference> | null;
    if (!item || typeof item.context !== 'string' || !contexts.includes(item.context) ||
        typeof item.view !== 'string' || typeof item.kind !== 'string' || !item.kind ||
        typeof item.name !== 'string' || !item.name) return null;
    const cr = parseCrView(item.view);
    const kind = cr ? cr.kind : normalizeKind(item.kind);
    if (!kind || (cr ? kind !== item.kind : viewForKind(kind) !== item.view)) return null;
    return {
        context: item.context, name: item.name, kind, view: item.view,
        namespace: typeof item.namespace === 'string' ? item.namespace : undefined,
        uid: typeof item.uid === 'string' ? item.uid : undefined,
    };
}

// Persist only resource coordinates. A restored pin is inert until its user requests details.
export function inspectorPins(tabs: BottomTab[], contexts: string[]): Reference[] {
    const refs = new Map<string, Reference>();
    for (const tab of tabs) {
        if (!tab.pinned || !tab.context) continue;
        const target = tab.linkTarget ?? tab.resourceMeta;
        if (!target) continue;
        const kind = normalizeKind(target.kind);
        const pin = reference({
            context: tab.context, kind: target.kind, view: tab.linkTarget?.view || viewForKind(kind),
            namespace: target.namespace, name: target.name, uid: tab.resourceMeta?.uid,
        }, contexts);
        if (pin) refs.set(JSON.stringify(pin), pin);
    }
    return [...refs.values()];
}

export function startupPins(rows: unknown[], contexts: string[]): BottomTab[] {
    const tabs = new Map<string, BottomTab>();
    for (const row of rows) {
        const pin = reference(row, contexts);
        if (!pin) continue;
        const { context, view, name, namespace, kind, uid } = pin;
        const id = `saved-reference/${JSON.stringify(pin)}`;
        tabs.set(id, {
            id, context, title: name, content: null, pinned: true, needsReopen: true, actionLabel: 'Details',
            resourceMeta: { kind, name, namespace, uid }, linkTarget: { kind, view, name, namespace, action: 'details' },
        });
    }
    return [...tabs.values()];
}

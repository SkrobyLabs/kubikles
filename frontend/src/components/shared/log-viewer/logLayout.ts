import { MAX_FIELD_NAME, type LogSample, type LogSources } from './structuredLogs';

export type LogMode = 'raw' | 'columns' | 'stacked';
export interface LogColumn { key: string; visible?: boolean; width?: number }
export interface LogLayout { mode: LogMode; wrap?: boolean; columns: LogColumn[] }

const BUILTINS = new Map([
    ['@time', 'Time (UTC)'], ['@appTime', 'App time'], ['@level', 'Level'], ['@message', 'Message'],
    ['@source', 'Source'], ['@pod', 'Pod'], ['@container', 'Container'], ['@format', 'Format'],
]);

export const fieldLabel = (key: string) => BUILTINS.get(key) ?? key;
export const MAX_COLUMNS = 48;
const replaceable = (c: LogColumn) => !BUILTINS.has(c.key) && c.key !== 'service' && c.visible === false;
export const canAddColumn = (layout: LogLayout) =>
    layout.columns.length < MAX_COLUMNS || layout.columns.some(replaceable);
export const DEFAULT_LAYOUT: LogLayout = {
    mode: 'raw',
    columns: ['@time', '@pod', '@container', '@level', 'service', '@message', '@source'].map(key => ({ key })),
};

export const minWidth = (key: string) => key === '@message' ? 240 : 72;
export const maxWidth = 1200;
const DEFAULT_WIDTHS = new Map([
    ['@time', 122], ['@appTime', 122], ['@level', 108], ['@pod', 172], ['@container', 118],
    ['@source', 215], ['@format', 90], ['@message', 260],
]);

export const columnWidth = ({ key, width }: LogColumn) => width ?? DEFAULT_WIDTHS.get(key) ?? 156;

export function visibleColumns(layout: LogLayout, sources: LogSources, sample: LogSample, showTime: boolean): LogColumn[] {
    return layout.columns.filter(({ key, visible }) => {
        if (key === '@message') return true;
        if (visible !== undefined) return visible;
        switch (key) {
            case '@time': return showTime;
            case '@pod': return sources.allPods;
            case '@container': return sources.allContainers;
            case '@source': return sample.counts.has(key);
            case 'service': return sample.services.size > 1;
            default: return true;
        }
    });
}

/** Keep chosen fields in their slots while hidden. Newly discovered keys are never added here. */
export function setColumn(layout: LogLayout, key: string, change: Partial<Omit<LogColumn, 'key'>>): LogLayout {
    const columns = layout.columns.slice();
    const index = columns.findIndex(c => c.key === key);
    if (index === -1) {
        if (columns.length >= MAX_COLUMNS) {
            const unused = columns.findIndex(replaceable);
            if (unused < 0) return layout;
            columns.splice(unused, 1);
        }
        columns.push({ key, ...change });
    } else {
        columns[index] = { ...columns[index], ...change };
    }
    return { ...layout, columns };
}

export function moveColumn(layout: LogLayout, from: string, to: string): LogLayout {
    const columns = layout.columns.slice();
    const start = columns.findIndex(c => c.key === from);
    const end = columns.findIndex(c => c.key === to);
    if (start === end || start < 0 || end < 0) return layout;
    columns.splice(end, 0, ...columns.splice(start, 1));
    return { ...layout, columns };
}

// JSON tuples avoid conflating context, namespace and workload names containing separators.
export const layoutKey = (context: string, namespace?: string, workload?: string) =>
    'kubikles_log_layout_v1:' + JSON.stringify(workload ? [context, namespace, workload] : [context]);

export function parseLayout(raw: string | null): LogLayout | null {
    if (!raw || raw.length > 100_000) return null;
    try {
        const data = JSON.parse(raw);
        if (!['raw', 'columns', 'stacked'].includes(data.mode) ||
            !Array.isArray(data.columns) || data.columns.length > MAX_COLUMNS) return null;
        const columns: LogColumn[] = [];
        const seen = new Set<string>();
        for (const { key, visible, width } of data.columns) {
            if (typeof key !== 'string' || !key || key.length > MAX_FIELD_NAME || seen.has(key) ||
                (key.startsWith('@') && !BUILTINS.has(key))) return null;
            seen.add(key);
            columns.push({
                key,
                visible: typeof visible === 'boolean' && key !== '@message' ? visible : undefined,
                width: Number.isInteger(width) && width >= minWidth(key) && width <= maxWidth ? width : undefined,
            });
        }
        if (!seen.has('@message')) return null;
        return { mode: data.mode, wrap: typeof data.wrap === 'boolean' ? data.wrap : undefined, columns };
    } catch {
        return null;
    }
}

/** Synchronous snapshots for concurrently mounted tabs. Only deliberate UI changes write to storage. */
export function createLayoutStore(storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
    const cache = new Map<string, LogLayout | null>();
    const listeners = new Set<() => void>();
    return {
        subscribe(notify: () => void) {
            listeners.add(notify);
            return () => { listeners.delete(notify); };
        },
        get(key: string) {
            if (!cache.has(key)) {
                try { cache.set(key, parseLayout(storage().getItem(key))); }
                catch { cache.set(key, null); }
            }
            return cache.get(key) ?? null;
        },
        set(key: string, layout: LogLayout | null) {
            cache.set(key, layout);
            try {
                if (layout) storage().setItem(key, JSON.stringify(layout));
                else storage().removeItem(key);
            } catch { /* Blocked or full browser storage: retain choices for this session. */ }
            listeners.forEach(notify => { notify(); });
        },
    };
}

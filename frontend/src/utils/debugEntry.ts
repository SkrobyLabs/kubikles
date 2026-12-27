import type { DebugLogEntry } from '~/context/DebugContext';
import { diagnosticText } from './diagnosticText';

export const severities = ['Error', 'Warning', 'Info', 'Debug', 'Unspecified'] as const;

// Frontend events may have object references, errors or cycles. Make a bounded
// snapshot once so an expanded row and the export preview describe the same event.
export function snapshotDetails(value: unknown, parents = new Set<object>()): unknown {
    if (value == null || typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value ?? null;
    if (typeof value !== 'object') return typeof value === 'bigint' ? String(value) : '[unavailable]';
    if (parents.has(value)) return '[circular]';
    if (parents.size >= 48) return '[depth limit]';
    parents.add(value);
    try {
        if (value instanceof Date) return value.toISOString();
        if (Array.isArray(value)) return value.map(child => snapshotDetails(child, parents));
        const entries = Object.entries(value);
        if (value instanceof Error) entries.push(['name', value.name], ['message', value.message], ['stack', value.stack]);
        return Object.fromEntries(entries.map(([k, v]) => [k, snapshotDetails(v, parents)]));
    } catch {
        return '[unavailable]';
    } finally {
        parents.delete(value);
    }
}

export function severity(entry: DebugLogEntry): { label: typeof severities[number]; inferred?: boolean } {
    const detail = entry.details as Record<string, unknown> | null;
    switch (String(detail?.level ?? detail?.severity ?? '').toLowerCase()) {
        case 'fatal': case 'error': return { label: 'Error' };
        case 'warn': case 'warning': return { label: 'Warning' };
        case 'info': return { label: 'Info' };
        case 'debug': case 'trace': return { label: 'Debug' };
    }
    if (detail?.error || /\b(?:error|failed|failure|panic)\b/i.test(entry.message)) return { label: 'Error', inferred: true };
    if (/\bwarn(?:ing)?\b/i.test(entry.message)) return { label: 'Warning', inferred: true };
    return { label: 'Unspecified' };
}

function sensitive(name: string) {
    return /(?:password|passwd|pin|token|clientkey(?:data)?|apikey|privatekey|authorization|cookie|secret|credentials?|kubeconfig|(?:^|db)connectionstring)$/i.test(name.replace(/[-_.\s]/g, ''));
}

function mask(value: unknown): unknown {
    if (typeof value === 'string') return diagnosticText(value)
        .replace(/(\b(?:set-cookie|cookie)\s*:\s*)[^\r\n]+/gi, '$1[masked]')
        .replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]+/g, '[masked]');
    if (Array.isArray(value)) return value.map(mask);
    if (!value || typeof value !== 'object') return value;
    const obj = value as Record<string, unknown>;
    const secret = obj.kind === 'Secret';
    const credential = typeof obj.name === 'string' && sensitive(obj.name);
    return Object.fromEntries(Object.entries(obj).map(([key, val]) => {
        const hidden = sensitive(key) || (secret && /^(data|stringData|metadata)$/i.test(key)) || (credential && key === 'value');
        return [diagnosticText(key), hidden ? '[masked]' : mask(val)];
    }));
}

export function debugExport(entries: DebugLogEntry[], unmasked: boolean) {
    let changed = 0;
    const output = unmasked ? entries : entries.map(entry => {
        const result = { ...entry, category: mask(entry.category), message: mask(entry.message), details: mask(entry.details) };
        if (JSON.stringify(entry) !== JSON.stringify(result)) changed++;
        return result;
    });
    return { json: JSON.stringify(output, null, 2), changed };
}

export function localDateTime(iso: string) {
    const time = new Date(iso);
    return new Date(time.valueOf() - time.getTimezoneOffset() * 60_000).toISOString().slice(0, -1);
}

export type DebugFilter = { query: string; source: string; category: string; level: string; session: string; from: string; to: string };
export const clearFilter: DebugFilter = { query: '', source: '', category: '', level: '', session: '', from: '', to: '' };

const searchable = new WeakMap<DebugLogEntry, string>();
export function filterDebug(entries: DebugLogEntry[], filter: DebugFilter) {
    const query = filter.query.trim().toLowerCase();
    const from = filter.from ? Date.parse(filter.from) : -Infinity;
    const to = filter.to ? Date.parse(filter.to) : Infinity;
    return entries.filter(entry => {
        if (filter.category && entry.category !== filter.category) return false;
        if (filter.source && entry.source !== filter.source) return false;
        if (filter.session && String(entry.session) !== filter.session) return false;
        if (filter.level && severity(entry).label !== filter.level) return false;
        const time = Date.parse(entry.timestamp);
        if (time < from || time > to) return false;
        if (!query) return true;
        if (!searchable.has(entry)) searchable.set(entry, [entry.message, entry.category, JSON.stringify(entry.details)].join(' ').toLowerCase());
        return searchable.get(entry)!.includes(query);
    });
}

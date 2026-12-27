import React, { useEffect, useRef, useState } from 'react';
import { useK8s } from '~/context';
import { useTabActive } from '../log-viewer/TabActiveContext';

export type ReadState<T> = { value?: T; fetched?: number; error?: string; denied?: boolean; loading: boolean; reload: () => void };

// Every read belongs to a named resource in one context. Late results from
// another context, resource incarnation, refresh or hidden tab are discarded.
export function useRelated<T>(key: string, enabled: boolean, read: () => Promise<T>): ReadState<T> {
    const { currentContext, lastRefresh } = useK8s();
    const visible = useTabActive();
    const [attempt, retry] = useState(0);
    const [result, setResult] = useState<{ scope: string; value?: T; error?: string; denied?: boolean; fetched: number }>();
    const scope = JSON.stringify([currentContext, key, attempt, lastRefresh]);
    const callback = useRef(read);
    callback.current = read;
    const active = !!currentContext && enabled && visible;
    useEffect(() => {
        if (!active) return;
        let here = true;
        void Promise.resolve().then(() => here ? callback.current() : undefined).then(value => {
            if (here) setResult({ scope, value, fetched: Date.now() });
        }, cause => {
            if (!here) return;
            const error = String(cause?.message || cause);
            setResult({ scope, error, denied: /forbidden|denied|unauthorized|cannot (get|list)|\b40[13]\b/i.test(error), fetched: Date.now() });
        });
        return () => { here = false; };
    }, [scope, active]);
    const current = active && scope === result?.scope ? result : undefined;
    return { ...current, loading: active && !current, reload: () => retry(n => n + 1) };
}

export function ReadNotice({ state, resource }: { state: ReadState<unknown>; resource: string }) {
    if (state.loading) return <p className="inspection-message" role="status">Reading {resource}…</p>;
    if (!state.error) return null;
    return <div className="inspection-message warning" role="status">
        <strong>{state.denied ? 'Access denied' : 'Unavailable'} · {resource}</strong>
        <p>{state.error}</p>
        <button className="inspection-link" onClick={state.reload}>Retry</button>
    </div>;
}

export function Bar({ value, max, label, kind }: { value: number | null | undefined; max: number; label: string; kind?: 'cpu' | 'memory' }) {
    const ratio = value != null && Number.isFinite(value) && max > 0 ? value / max : null;
    if (ratio == null) return <span title="No reading">—</span>;
    return <span className="inspection-bar" data-kind={kind} role="img" aria-label={`${label} · ${Math.round(ratio * 100)}%`}
        title={`${label} · ${Math.round(ratio * 100)}%`} data-high={ratio >= .9}>
        <span style={{ width: `${Math.min(Math.max(ratio * 100, 0), 100)}%` }} />
    </span>;
}

// Read filtered objects only when the user opens a grouped inspection.
// Windowed lists select lightweight identities, then use one LIST per
// selected namespace. No GET per row or broadening to unselected namespaces.
export function useListed(
    view: { selectAllRefs: () => Promise<{ uid: string }[]> } | null | undefined,
    items: any[] | undefined, namespaces: string[], list: (id: string, namespace: string) => Promise<any[]>,
) {
    const local = useRef<{ items: any[]; uids?: Set<string> }>({ items: [] });
    local.current.items = items || [];
    const track = React.useCallback((uids: Set<string>) => { local.current.uids = uids; }, []);
    const read = async () => {
        if (!view) {
            const { items, uids } = local.current;
            return items.filter(item => !uids || uids.has(item.metadata?.uid));
        }
        const wanted = new Set((await view.selectAllRefs()).map(ref => ref.uid));
        const matches: any[] = [];
        if (!wanted.size) return matches;
        for (const ns of namespaces.includes('*') ? [''] : namespaces) {
            for (const item of await list('', ns) || []) {
                if (wanted.has(item.metadata?.uid)) matches.push(item);
            }
        }
        return matches;
    };
    return { track: view ? undefined : track, read };
}

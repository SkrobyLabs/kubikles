import React, { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookmarkIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';

export interface Observation {
    context: string;
    namespace?: string;
    kind: string;
    name: string;
    uid?: string;
    container?: string;
    source: string;
    at: number;
    text: string;
}

export function observationKey(item: Observation): string {
    return JSON.stringify([item.context, item.kind, item.name, item.namespace, item.uid, item.container, item.source, item.at, item.text]);
}

interface Evidence {
    items: Observation[];
    reference: Observation | null;
    mark: (observation: Observation | null) => void;
    toggle: (observation: Observation) => void;
}

const EvidenceContext = createContext<Evidence>({ items: [], reference: null, mark() {}, toggle() {} });
export const useEvidence = () => useContext(EvidenceContext);

export function utcTime(ms: number) {
    return new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
}

// Session only. In particular, selected log text must never go to localStorage,
// the system clipboard, analytics, a plugin or a link without explicit action.
export function EvidenceProvider({ children }: { children: React.ReactNode }) {
    const [items, setItems] = useState<Observation[]>([]);
    const [reference, mark] = useState<Observation | null>(null);
    const toggle = useCallback((observation: Observation) => {
        if (!Number.isFinite(observation.at) || !observation.context) return;
        const key = observationKey(observation);
        setItems(current => current.some(i => observationKey(i) === key)
            ? current.filter(i => observationKey(i) !== key)
            : [...current, observation].sort((a, b) => a.at - b.at));
        mark(current => current && observationKey(current) === key ? null : current);
    }, []);
    const value = useMemo(() => ({ items, reference, mark, toggle }), [items, reference, toggle]);
    return <EvidenceContext.Provider value={value}>{children}</EvidenceContext.Provider>;
}

export function PinObservation({ value, label = 'Pin reading' }: { value: Observation; label?: string }) {
    const { items, toggle } = useEvidence();
    const pinned = items.some(i => observationKey(i) === observationKey(value));
    return <button className="evidence-pin" type="button" aria-pressed={pinned} disabled={!value.context || !Number.isFinite(value.at)}
        title={pinned ? 'Remove from pinned evidence' : label} onClick={() => toggle(value)}>
        <BookmarkIcon /> {pinned ? 'Pinned' : label}
    </button>;
}

export function EvidenceButton() {
    const { currentContext } = useK8s();
    const { items, reference, mark, toggle } = useEvidence();
    const [open, setOpen] = useState(false);
    const dialog = useRef<HTMLDialogElement>(null);
    const id = useId();
    useEffect(() => {
        if (!open) return;
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, [open]);
    const anchor = reference?.context === currentContext ? reference : null;
    return <>
        {anchor && <button className="strip-button no-drag evidence-time" title={`Clear reference · ${utcTime(anchor.at)}`}
            onClick={() => mark(null)}>{utcTime(anchor.at).slice(11)} <XMarkIcon /></button>}
        <button className="strip-button no-drag" title="Pinned evidence" aria-label="Pinned evidence" onClick={() => setOpen(true)}>
            <BookmarkIcon /> {items.length || null}
        </button>
        {open && <dialog className="workspace-dialog evidence-dialog no-drag" ref={dialog} aria-labelledby={id} aria-modal="true"
            onCancel={e => { e.preventDefault(); setOpen(false); }}>
            <header>
                <h2 id={id}>Pinned evidence</h2>
                <span>Kept for this session</span>
                <button aria-label="Close evidence" onClick={() => setOpen(false)}><XMarkIcon /></button>
            </header>
            <div className="evidence-items">
                {!items.length && <p>Pin a reading, event or log line to compare observations in time order.</p>}
                {items.map(item => {
                    const here = item.context === currentContext;
                    const chosen = anchor && observationKey(item) === observationKey(anchor);
                    return <article key={observationKey(item)}>
                        <div className="flex flex-wrap items-center gap-2">
                            <strong>{item.context}</strong>
                            <span>{[item.namespace, item.name, item.container].filter(Boolean).join(' / ')}</span>
                            <span>{item.kind}</span>
                            <button className="ml-auto" aria-label={`Remove ${item.name} evidence`} onClick={() => toggle(item)}><XMarkIcon /></button>
                        </div>
                        <p>{item.source} · {utcTime(item.at)}</p>
                        {item.uid && <code>UID {item.uid}</code>}
                        <pre>{item.text}</pre>
                        {here ? <button className={chosen ? 'workspace-primary' : ''} onClick={() => { mark(chosen ? null : item); setOpen(false); }}>
                            {chosen ? 'Clear reference time' : 'Use as reference time'}
                        </button> : <p>Switch to {item.context} to use its reference time.</p>}
                    </article>;
                })}
            </div>
        </dialog>}
    </>;
}

import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDownIcon, ArrowUpIcon, LockClosedIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { defaultListOrder } from './resourceAttention';
import { MIN_COLUMN_WIDTHS, fixedField, movableNeighbor, type ColumnWidths } from './resourceListColumns';

interface Field { key: string; label: React.ReactNode; defaultHidden?: boolean; isColumnSelector?: boolean; isSelectionColumn?: boolean }
interface Props {
    columns: Field[];
    hidden: Set<string>;
    order: string[];
    widths: ColumnWidths;
    overrides: ColumnWidths;
    sample: Record<string, string>;
    onDismiss: () => void;
    onApply: (hidden: Set<string>, order: string[], widths: ColumnWidths) => void;
}

function inOrder(fields: Field[], keys: string[]) {
    if (!keys.length) return defaultListOrder(fields);
    const index = new Map(keys.map((key, i) => [key, i]));
    return [...fields].sort((a, b) => (index.get(a.key) ?? Infinity) - (index.get(b.key) ?? Infinity));
}

// Read the already-rendered sample. No extra fetches, access to hidden values,
// or mounting row renderers (which may start watches or interactive menus).
export function renderedSample(root: HTMLElement | null) {
    const sample: Record<string, string> = {};
    const row = root?.querySelector('tr[data-index]');
    row?.querySelectorAll<HTMLElement>('td[data-field]').forEach(td => {
        const key = td.dataset.field;
        if (key && !/password|token|secret|data|value/i.test(key)) sample[key] = td.innerText.trim().slice(0, 100);
    });
    return sample;
}

export default function ColumnConfigurator({ columns, hidden, order, widths, overrides, sample, onDismiss, onApply }: Props) {
    const id = useId();
    const dialog = useRef<HTMLDialogElement>(null);
    const fields = columns.filter(c => !c.isColumnSelector && !c.isSelectionColumn);
    const [draft, setDraft] = useState(() => inOrder(fields, order));
    const [excluded, setExcluded] = useState(() => new Set(fields.filter(c => hidden.has(c.key) && !fixedField(c)).map(c => c.key)));
    const [sizes, setSizes] = useState(overrides);
    const [query, setQuery] = useState('');
    const [reset, setReset] = useState(false);
    const visible = draft.filter(c => !excluded.has(c.key));
    const fieldName = (col: Field) => typeof col.label === 'string' ? col.label : col.key;
    const width = (col: Field) => sizes[col.key] || (reset ? undefined : widths[col.key]) || MIN_COLUMN_WIDTHS[col.key] || 100;
    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, []);

    function move(index: number, by: -1 | 1) {
        const dest = movableNeighbor(draft, index, by);
        if (!draft[dest] || fixedField(draft[dest]) || fixedField(draft[index])) return;
        const next = [...draft];
        [next[index], next[dest]] = [next[dest], next[index]];
        setDraft(next);
    }

    function restoreDefaults() {
        setExcluded(new Set(fields.filter(col => col.defaultHidden).map(col => col.key)));
        setDraft(defaultListOrder(fields));
        setSizes({});
        setReset(true);
        setQuery('');
    }

    function apply() {
        const keys = draft.map(col => col.key);
        const sameAsDefault = defaultListOrder(fields).every((col, i) => col.key === keys[i]);
        onApply(excluded, sameAsDefault ? [] : keys, sizes);
        onDismiss();
    }

    const shown = draft.filter(c => (fieldName(c) + ' ' + c.key).toLowerCase().includes(query.trim().toLowerCase()));
    return createPortal(
        <dialog ref={dialog} className="workspace-dialog column-dialog" aria-labelledby={id} aria-modal="true"
            onCancel={e => { e.preventDefault(); onDismiss(); }}>
            <header>
                <h2 id={id}>Choose columns</h2>
                <span>{visible.length} of {fields.length} visible</span>
                <button type="button" onClick={onDismiss} aria-label="Close column settings"><XMarkIcon /></button>
            </header>
            <div className="column-preview" tabIndex={0} aria-label="Column preview">
                {visible.map(col => (
                    <div key={col.key} style={{ width: width(col) }}>
                        <strong className="truncate">{fieldName(col)}</strong>
                        <span className="truncate">{sample[col.key] || '—'}</span>
                    </div>
                ))}
            </div>
            <div className="column-search">
                <input type="search" autoFocus autoComplete="off" placeholder="Find a field…" aria-label="Search columns"
                    value={query} onChange={e => setQuery(e.target.value)} />
                <button onClick={() => setExcluded(new Set())}>Show all</button>
                <button onClick={restoreDefaults}>Reset</button>
            </div>
            <div className="column-fields">
                {shown.map(col => {
                    const i = draft.indexOf(col);
                    const title = fieldName(col);
                    const locked = fixedField(col);
                    const included = !excluded.has(col.key);
                    return <div className="column-field" key={col.key}
                        onKeyDown={e => {
                            if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
                            e.preventDefault();
                            move(i, e.key === 'ArrowUp' ? -1 : 1);
                        }}>
                        <label>
                            <input type="checkbox" checked={included} disabled={locked} onChange={() => {
                                const next = new Set(excluded);
                                if (included) next.add(col.key); else next.delete(col.key);
                                setExcluded(next);
                            }} />
                            <span className="truncate">{title}</span>
                            {locked && <LockClosedIcon title="Fixed field" />}
                        </label>
                        <input type="number" min="50" max="1200" step="10" value={sizes[col.key] ?? ''}
                            placeholder={String(Math.round(width(col)))} disabled={!included} aria-label={`${title} width in pixels`}
                            onChange={e => {
                                const next = { ...sizes };
                                if (e.target.value) next[col.key] = Number(e.target.value);
                                else delete next[col.key];
                                setSizes(next);
                            }}
                            onBlur={() => {
                                if (sizes[col.key] != null) setSizes({ ...sizes, [col.key]: Math.max(50, Math.min(1200, Math.round(sizes[col.key]))) });
                            }} />
                        <span>px</span>
                        <button aria-label={`Move ${title} up`} disabled={locked || movableNeighbor(draft, i, -1) < 0}
                            onClick={() => move(i, -1)}><ArrowUpIcon /></button>
                        <button aria-label={`Move ${title} down`} disabled={locked || movableNeighbor(draft, i, 1) < 0}
                            onClick={() => move(i, 1)}><ArrowDownIcon /></button>
                    </div>;
                })}
                {!shown.length && <p>No matching columns</p>}
            </div>
            <footer>
                <span>Alt + ↑ or ↓ moves a field</span>
                <button onClick={onDismiss}>Cancel</button>
                <button className="workspace-primary" disabled={!visible.length} onClick={apply}>Apply columns</button>
            </footer>
        </dialog>, document.body);
}

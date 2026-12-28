import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BookmarkIcon, DocumentDuplicateIcon, PencilIcon, StarIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline';
import type { SavedView, ViewConfig } from '~/hooks/useSavedViews';
import { describeFilters, missingNamespaces, scopeLabel, viewFields } from './savedViewPresentation';

interface Props {
    views: SavedView[];
    activeViewId: string | null;
    isDirty: boolean;
    namespaced: boolean;
    namespaces?: string[];
    columns: any[];
    onSave: (name: string, config: ViewConfig) => SavedView;
    onLoad: (id: string | null) => void;
    onUpdate: (id: string, config: ViewConfig) => void;
    onDelete: (id: string) => void;
    onRename: (id: string, name: string) => void;
    onDuplicate: (id: string) => SavedView | null;
    onSetDefault: (id: string) => void;
    onCompare?: (view: SavedView) => void;
    getCurrentConfig: () => ViewConfig;
}

export default function SavedViewsDropdown({
    views, activeViewId, isDirty, namespaced, namespaces, columns,
    onSave, onLoad, onUpdate, onDelete, onRename, onDuplicate, onSetDefault, onCompare, getCurrentConfig,
}: Props) {
    const id = useId();
    const [open, setOpen] = useState(false);
    const dialog = useRef<HTMLDialogElement>(null);
    const [selected, setSelected] = useState<string | null>(null);
    const [editing, setEditing] = useState<'create' | 'rename' | 'delete' | 'replace' | null>(null);
    const [name, setName] = useState('');
    const active = views.find(v => v.id === activeViewId);
    const chosen = views.find(v => v.id === selected);
    const view = chosen || getCurrentConfig();
    const missing = missingNamespaces(view, namespaces);
    const fields = viewFields(view, columns);
    const filters = describeFilters(view);
    const close = () => setOpen(false);
    const select = (key: string | null) => { setSelected(key); setEditing(null); };
    const load = (key: string | null) => { onLoad(key); close(); };

    useEffect(() => {
        if (!open) return;
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, [open]);

    function save(e: React.FormEvent) {
        e.preventDefault();
        if (!name.trim()) return;
        if (editing === 'rename' && chosen) { onRename(chosen.id, name.trim()); setEditing(null); }
        else select(onSave(name.trim(), getCurrentConfig()).id);
    }

    return <>
        <button type="button" className="resource-quick" aria-label="Saved views" aria-haspopup="dialog"
            aria-pressed={!!active} title={`${active?.name || 'Saved views'}${isDirty ? ' · Unsaved changes' : ''}`}
            onClick={() => { select(active?.id || views[0]?.id || null); setOpen(true); }}>
            <BookmarkIcon className="w-4 h-4" /> <span className="truncate">{active?.name || 'Views'}</span>
            {isDirty && <span className="text-amber-400" aria-label="Unsaved changes">●</span>}
        </button>
        {open && createPortal(<dialog ref={dialog} className="workspace-dialog views-dialog" aria-labelledby={id} aria-modal="true"
            onCancel={e => { e.preventDefault(); if (editing) setEditing(null); else close(); }}>
            <header>
                <h2 id={id}>Saved views</h2>
                <span>{views.length} saved</span>
                <button aria-label="Close saved views" onClick={close}><XMarkIcon /></button>
            </header>
            <div className="view-layout">
                <div className="view-library">
                    <button aria-pressed={!chosen} onClick={() => select(null)}>Current table{isDirty && ' •'}</button>
                    {views.map(v => <button key={v.id} onClick={() => select(v.id)} aria-pressed={v.id === selected}>
                        <span>{v.name} {active?.id === v.id && ' · Active'}</span>
                        {v.isDefault && <StarIcon aria-label="Default" className="fill-current" />}
                    </button>)}
                    <button onClick={() => { select(null); setName(''); setEditing('create'); }}>+ Save current view</button>
                </div>
                <div className="view-preview">
                    <h3>{chosen?.name || 'Current table'}</h3>
                    {chosen && <div className="view-manage">
                        <button title="Rename" aria-label="Rename" onClick={() => { setName(chosen.name); setEditing('rename'); }}><PencilIcon /></button>
                        <button title="Duplicate" aria-label="Duplicate" onClick={() => select(onDuplicate(chosen.id)?.id || chosen.id)}><DocumentDuplicateIcon /></button>
                        <button title="Delete" aria-label="Delete" onClick={() => setEditing('delete')}><TrashIcon /></button>
                        <button onClick={() => onSetDefault(chosen.id)}>{chosen.isDefault ? 'Remove default' : 'Set as default'}</button>
                    </div>}
                    {(editing === 'create' || editing === 'rename') && <form onSubmit={save} className="view-manage">
                        <input autoFocus type="text" placeholder="View name" aria-label="View name" value={name}
                            onChange={e => setName(e.target.value)} />
                        <button type="submit" className="workspace-primary" disabled={!name.trim()}>Save</button>
                        <button type="button" onClick={() => setEditing(null)}>Cancel</button>
                    </form>}
                    {chosen && (editing === 'delete' || editing === 'replace') && <div className="view-manage">
                        <p>{editing === 'delete' ? `Delete “${chosen.name}”?` : 'Replace this view with the current table settings?'}</p>
                        <button onClick={() => {
                            if (editing === 'delete') { onDelete(chosen.id); select(null); }
                            else { onUpdate(chosen.id, getCurrentConfig()); setEditing(null); }
                        }}>{editing === 'delete' ? 'Delete view' : 'Replace view'}</button>
                        <button onClick={() => setEditing(null)}>Cancel</button>
                    </div>}
                    <dl>
                        <dt>Scope</dt><dd>{scopeLabel(view, namespaced)}</dd>
                        <dt>Filter</dt><dd>{view.query || 'No search'}{filters.map(text => <div key={text}>{text}</div>)}</dd>
                        <dt>Sort</dt><dd>{view.sortConfig?.key ? `${view.sortConfig.key} · ${view.sortConfig.direction === 'asc' ? 'Ascending' : 'Descending'}` : 'As listed'}</dd>
                        <dt>Columns</dt><dd>{fields.map(c => <span className="view-column" key={c.key}>{c.label}
                            {view.columnWidths?.[c.key] && ` · ${view.columnWidths[c.key]} px`}</span>)}</dd>
                    </dl>
                    {!!missing.length && <p role="status" className="text-amber-400">
                        {missing.join(', ')} {missing.length === 1 ? 'is' : 'are'} missing from this context’s namespace list. Access may be limited.
                    </p>}
                </div>
            </div>
            <footer>
                {(active || isDirty) && <button onClick={() => load(null)}>Reset table</button>}
                {chosen && <>
                    <button onClick={() => setEditing('replace')}>Update from table</button>
                    {onCompare && <button onClick={() => { onCompare(chosen); close(); }}>Compare beside list</button>}
                    <button className="workspace-primary" onClick={() => load(chosen.id)}>
                        {isDirty && active?.id === chosen.id ? 'Revert changes' : 'Open view'}
                    </button>
                </>}
            </footer>
        </dialog>, document.body)}
    </>;
}

import React, { useEffect, useRef, useState } from 'react';
import { ChevronDownIcon, ChevronUpIcon, ViewColumnsIcon, XMarkIcon } from '@heroicons/react/20/solid';
import { canAddColumn, fieldLabel, type LogMode } from './logLayout';
import type { LogDisplay } from './useLogDisplay';

const icon = 'p-1 rounded hover:bg-surface-hover disabled:opacity-25 disabled:cursor-default';

function FieldsDialog({ display, close }: { display: LogDisplay; close: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [query, setQuery] = useState('');
    const [sample, setSample] = useState(display.sampleFields);
    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, []);
    const { layout, view, workload, separate } = display;
    const chosen = view.visible.map(c => c.key);
    const available = new Set([...layout.columns.map(c => c.key), '@appTime', '@format', ...sample.counts.keys()]);
    const hidden = [...available].filter(key => !chosen.includes(key)).sort((a, b) =>
        (sample.counts.get(b) ?? 0) - (sample.counts.get(a) ?? 0) || fieldLabel(a).localeCompare(fieldLabel(b)));
    const matches = (key: string) => (key + ' ' + fieldLabel(key)).toLowerCase().includes(query.trim().toLowerCase());
    const canAdd = canAddColumn(layout);

    const field = (key: string) => {
        const index = chosen.indexOf(key);
        const label = fieldLabel(key);
        const visible = index >= 0;
        const disabled = key === '@message' || (!canAdd && !layout.columns.some(c => c.key === key));
        return (
            <div key={key} className="flex items-center gap-2 px-2 py-0.5 rounded hover:bg-surface-light">
                <label className="flex items-center flex-1 min-w-0 gap-2 py-1 cursor-pointer" title={label}>
                    <input type="checkbox" className="accent-primary" checked={visible} disabled={disabled}
                        aria-label={label} onChange={() => display.toggleColumn(key, true)} />
                    <span className={`truncate ${key.startsWith('@') ? '' : 'font-mono'}`}>{label}</span>
                </label>
                <span className="text-gray-400 tabular-nums" title="Present in sampled entries">
                    {sample.counts.get(key) ?? 0}/{sample.size}
                </span>
                {visible && (
                    <div className="flex">
                        <button type="button" className={icon} aria-label={`Move ${label} up`} disabled={index === 0}
                            onClick={() => display.move(key, chosen[index - 1])}><ChevronUpIcon className="w-4 h-4" /></button>
                        <button type="button" className={icon} aria-label={`Move ${label} down`} disabled={index === chosen.length - 1}
                            onClick={() => display.move(key, chosen[index + 1])}><ChevronDownIcon className="w-4 h-4" /></button>
                    </div>
                )}
            </div>
        );
    };

    return (
        <dialog ref={dialog} aria-label="Log fields" className="log-fields-dialog rounded-lg border border-border shadow-xl text-xs"
            onCancel={close} onClick={e => { if (e.target === dialog.current) close(); }}>
            <div className="flex flex-col max-h-[inherit]">
                <div className="p-4 border-b border-border space-y-2">
                    <div className="flex items-center justify-between">
                        <h2 className="text-sm font-medium">Log fields</h2>
                        <button type="button" className={icon} onClick={close} aria-label="Close fields"><XMarkIcon className="w-4 h-4" /></button>
                    </div>
                    <div className="truncate" title={display.context}>Context <strong>{display.context || 'Default'}</strong></div>
                    {workload && (
                        <label className="flex items-center gap-2 cursor-pointer">
                            <input type="checkbox" checked={separate} className="accent-primary"
                                onChange={e => display.setSeparate(e.target.checked)} />
                            <span className="truncate" title={workload}>Use a separate layout for {workload}</span>
                        </label>
                    )}
                    <input type="search" aria-label="Find a field" placeholder="Find a field…" value={query}
                        onChange={e => setQuery(e.target.value)}
                        className="w-full rounded bg-background border border-border px-2 py-1.5 focus:border-primary outline-none" />
                    <div className="flex justify-between gap-2 text-gray-400">
                        <span>{sample.structured} structured in the last {sample.size} entries{sample.limited ? ' · sample limited' : ''}</span>
                        <button type="button" className="hover:underline" onClick={() => setSample(display.sampleFields())}>Resample</button>
                    </div>
                </div>
                <div className="px-2 py-2 overflow-y-auto min-h-0">
                    {chosen.some(matches) && <h3 className="px-2 py-1 font-medium text-gray-400">Column order</h3>}
                    {chosen.filter(matches).map(field)}
                    {hidden.some(matches) && <h3 className="px-2 py-1 font-medium text-gray-400">Hidden</h3>}
                    {hidden.filter(matches).map(field)}
                    {![...available].some(matches) && <p className="p-3 text-gray-400">No matching fields</p>}
                </div>
                <div className="p-3 border-t border-border space-y-2">
                    {!canAdd && <p className="text-amber-400">Hide a custom field to make room for another.</p>}
                    {view.mode === 'raw' && <p>Choosing a field switches to Columns.</p>}
                    {view.mode === 'stacked' && <p>Stacked always displays Message below the other fields.</p>}
                    <div className="flex justify-between items-center">
                        <button type="button" className="px-2 py-1 rounded hover:bg-surface-hover" onClick={display.reset}>
                            {separate ? 'Use context layout' : 'Reset context layout'}
                        </button>
                        <button type="button" className="px-4 py-1.5 text-white rounded bg-primary hover:bg-primary-hover" onClick={close}>Done</button>
                    </div>
                </div>
            </div>
        </dialog>
    );
}

export const LogDisplayControls = React.memo(function LogDisplayControls({ display }: { display: LogDisplay }) {
    const [open, setOpen] = useState(false);
    const { mode, sample, columns } = display.view;
    const detected = sample.structured > 0;
    const service = mode !== 'raw' && sample.services.size === 1 && !columns.some(c => c.key === 'service') &&
        !display.layout.columns.some(c => c.key === 'service' && c.visible === false)
        ? [...sample.services][0] : '';
    return (
        <>
            {service && <span className="log-service max-w-28 text-xs truncate text-gray-400 mr-1" title={`Sampled service: ${service}`}>{service}</span>}
            <select value={mode} aria-label="Log view"
                title={detected ? 'Structured logs detected' : 'Log view'}
                onChange={e => display.setMode(e.target.value as LogMode)}
                className="bg-background border border-border text-text rounded text-xs pl-2 pr-8 py-1">
                <option value="raw">Raw</option>
                <option value="columns">Columns</option>
                <option value="stacked">Stacked</option>
            </select>
            <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog"
                title={detected && mode === 'raw' ? 'Structured logs detected · choose fields' : 'Choose and arrange log fields'}
                className={`flex items-center gap-1 rounded text-xs px-1.5 py-1 hover:bg-surface-hover ${detected && mode === 'raw' ? 'text-sky-400' : 'text-text'}`}>
                <ViewColumnsIcon className="h-4 w-4" />Fields
            </button>
            {open && <FieldsDialog display={display} close={() => setOpen(false)} />}
        </>
    );
});

export function LogFieldFilter({ display }: { display: LogDisplay }) {
    const filter = display.fieldFilter;
    if (!filter) return null;
    return (
        <div className="flex shrink-0 py-1 px-3 border-b border-border">
            <button type="button" aria-label="Clear field filter" title="Clear field filter"
                className="flex items-center gap-2 max-w-full rounded text-xs px-2 py-1 text-text bg-primary/20 hover:bg-primary/30"
                onClick={() => display.filterBy(null)}>
                <span className="truncate">{fieldLabel(filter.key)} = {filter.value || '""'}</span>
                <XMarkIcon className="w-3 h-3 shrink-0" />
            </button>
        </div>
    );
}

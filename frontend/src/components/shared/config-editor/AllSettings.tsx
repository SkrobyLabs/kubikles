import { useEffect, useRef, useState } from 'react';
import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { displaySetting, type Preference } from './preferences';
import SettingsHeader, { type Navigate } from './SettingsHeader';
import type { PreferenceSource } from './usePreferences';

export function hasControl(row: Preference) {
    return row.path.startsWith('ui.sidebar.') || row.path.startsWith('kubernetes.') || row.path.startsWith('ai.provider') ||
        (row.field.type !== 'hidden' && !!row.field.type);
}

export default function AllSettings({ source, navigate }: { source: PreferenceSource; navigate: Navigate }) {
    const { rows, schema, change } = source;
    const [query, search] = useState('');
    const [scope, select] = useState('');
    const [onlyChanged, filter] = useState(false);
    const [notice, announce] = useState('');
    const input = useRef<HTMLInputElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const sectionName = (key: string) => schema[key]?._meta?.label || key;
    const scopes = [...new Set(rows.map(row => row.section))];
    const scoped = rows.filter(row => (!scope || scope === row.section) &&
        [sectionName(row.section), row.path, row.field.label, row.field.description, row.field.subtext]
            .join(' ').toLowerCase().includes(query.trim().toLowerCase()));
    const changed = scoped.filter(row => row.changed);
    const items = onlyChanged ? changed : scoped;

    useEffect(() => {
        const key = (event: KeyboardEvent) => {
            if (document.querySelector('.preference-reset-dialog[open]')) return;
            if ((event.metaKey || event.ctrlKey) && event.key === 'f') {
                event.preventDefault();
                event.stopPropagation();
                input.current?.select();
            }
            if (event.key === 'Escape' && query) {
                event.preventDefault();
                search('');
            }
        };
        window.addEventListener('keydown', key, true);
        return () => window.removeEventListener('keydown', key, true);
    }, [query]);

    function reset(row: Preference, index: number) {
        change(row.path, row.initial);
        announce(row.path + ' reset');
        requestAnimationFrame(() => {
            const links = list.current?.querySelectorAll<HTMLButtonElement>('.settings-row-link');
            (links?.[index] ?? links?.[index - 1] ?? input.current)?.focus();
        });
    }

    return <div className="settings-workspace">
        <SettingsHeader navigate={navigate} mode="all">
            <div className="settings-search">
                <MagnifyingGlassIcon/>
                <input ref={input} autoFocus value={query} onChange={e => search(e.target.value)}
                    placeholder="Search labels, paths and descriptions" aria-label="Search all settings" spellCheck={false}/>
                {query && <button aria-label="Clear search" onClick={() => search('')}><XMarkIcon/></button>}
            </div>
        </SettingsHeader>
        <div className="settings-scope">
            <select className="workspace-control" aria-label="Settings section" value={scope} onChange={e => select(e.target.value)}>
                <option value="">All sections</option>
                {scopes.map(key => <option key={key} value={key}>{sectionName(key)}</option>)}
            </select>
            <div className="workspace-segment">
                <button aria-pressed={!onlyChanged} onClick={() => filter(false)}>All ({scoped.length})</button>
                <button aria-pressed={onlyChanged} onClick={() => filter(true)}>Overrides ({changed.length})</button>
            </div>
            <span>Use Flat or JSON to edit several values together.</span>
        </div>
        <div className="settings-grid" ref={list}>
            <table aria-label="All settings">
                <thead><tr><th>Setting</th><th>Current</th><th>Default</th><th>Actions</th></tr></thead>
                <tbody>{items.map((row, i) => <tr key={row.path} data-changed={row.changed || undefined}>
                    <td>
                        <button className="settings-row-link" onClick={() => navigate(hasControl(row) ? 'ui' : 'json', row.path)}>
                            {row.field.label || row.path}
                        </button>
                        <code>{row.path}</code>
                        <p>{row.field.description}</p>
                    </td>
                    <td>{displaySetting(row.path, row.value)}{row.changed && <small>Overridden</small>}</td>
                    <td>{displaySetting(row.path, row.initial)}</td>
                    <td><div>
                        <button className="inspection-link" aria-label={'Edit ' + row.path + ' in JSON'}
                            onClick={() => navigate('json', row.path)}>JSON</button>
                        <button className="inspection-link" aria-label={'Reset ' + row.path}
                            disabled={!row.changed} onClick={() => reset(row, i)}>Reset</button>
                    </div></td>
                </tr>)}</tbody>
            </table>
            {!items.length && <p>No matching settings. <button className="inspection-link"
                onClick={() => { search(''); select(''); filter(false); }}>Clear filters</button></p>}
        </div>
        <div className="settings-foot">
            <span role="status">{notice || 'Select a setting to edit it'}</span>
            <span>{items.length} of {rows.length} settings</span>
        </div>
    </div>;
}

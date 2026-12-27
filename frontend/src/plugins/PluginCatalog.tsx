import { useState } from 'react';
import {
    CommandLineIcon, DocumentTextIcon,
    LockClosedIcon, LockOpenIcon, MagnifyingGlassIcon, ShieldCheckIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { RemoveLocalPlugin, SetLocalPluginPinned } from 'wailsjs/go/app/App';
import { usePluginPreferences } from './PluginHost';
import { accessChanges, matchesCatalog, permissionInfo, releaseAction } from './pluginSettingsModel';
import type { ReleaseSelection } from './PluginReviewPanel';
import type { PluginStatus } from './runtime';
import type { CatalogItem } from './usePluginManager';

export type ReviewRelease = (selection: ReleaseSelection) => void;

export function PinButton({ plugin, disabled }: { plugin: PluginStatus; disabled?: boolean }) {
    const { saving, update } = usePluginPreferences();
    const [error, setError] = useState('');
    const { local } = plugin;
    if (!local?.version || plugin.readOnlyReason) return null;
    const Icon = local.pinned ? LockOpenIcon : LockClosedIcon;
    return <>
        <button type="button" className="plugin-action" disabled={disabled} aria-disabled={!!saving || disabled}
            title={local.pinned ? 'Allow reviewed version changes' : 'Block updates and rollback until explicitly unpinned'}
            onClick={async () => {
                if (saving) return;
                setError('');
                try {
                    await update(plugin.id, () => SetLocalPluginPinned(plugin.id, local.revision, !local.pinned));
                } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                }
            }}>
            <Icon aria-hidden className="size-4" />{local.pinned ? 'Unpin' : 'Pin version'}
        </button>
        {error && <p role="alert" className="plugin-error basis-full">{error}</p>}
    </>;
}

export function VersionActions({ plugin, item, review }: {
    plugin: PluginStatus;
    item: CatalogItem;
    review: ReviewRelease;
}) {
    const { saving } = usePluginPreferences();
    const { local } = plugin;
    if (!local?.version) return null;
    const alternatives = item.releases.filter(r => r.version !== local.version);
    const previous = alternatives.find(r => r.version === local.previousVersion);
    const rollback = previous && releaseAction(previous.version, local.version) === 'Roll back' ? previous : undefined;
    const update = alternatives.find(r => r.version === item.updateVersion)?.version;
    const other = alternatives.find(r => r.version !== update && r.version !== rollback?.version);
    const locked = plugin.readOnlyReason || item.readOnlyReason;
    return (
        <div className="plugin-version-actions">
            <p role="status" className="mr-auto">{local.pinned
                ? 'Pinned to v' + local.version + '. Unpin to change versions.'
                : update ? 'Update available · v' + update : local.retained ? 'Saved on this device' : 'Up to date'}</p>
            {!locked && <>
                {!local.pinned && <>
                    {update && <button type="button" className="plugin-action plugin-primary" disabled={!!saving}
                        onClick={() => review({ item, current: plugin, version: update })}>Review update</button>}
                    {rollback && <button type="button" className="plugin-action" disabled={!!saving}
                        onClick={() => review({ item, current: plugin, version: rollback.version })}>
                        Roll back to v{rollback.version}…
                    </button>}
                    {!update && !rollback && other && <button type="button" className="plugin-action" disabled={!!saving}
                        onClick={() => review({ item, current: plugin, version: other.version })}>Change version…</button>}
                </>}
                <PinButton plugin={plugin} />
            </>}
        </div>
    );
}

function MissingRelease({ item }: { item: CatalogItem }) {
    const { update, saving } = usePluginPreferences();
    const [confirm, setConfirm] = useState(false);
    const [error, setError] = useState('');
    function cancel() {
        setConfirm(false);
        setError('');
    }
    return <div className="mt-2" data-escape-scope={confirm || undefined} onKeyDown={event => {
        if (event.key === 'Escape' && confirm) {
            event.stopPropagation();
            if (!saving) cancel();
        }
    }}>
        <p className="mb-1">{confirm ? 'This clears its pin, permissions and saved releases. Changed files are moved aside.'
            : item.latest ? 'Remove the installation record to install a fresh copy from Add plugin.'
                : 'Restore the saved copy and rescan, or remove its record and use Add plugin to reinstall.'}</p>
        <details className="plugin-technical">
            <summary>Technical details</summary>
            <p>Plugin ID <code>{item.id}</code></p>
            <p>Expected SHA-256 <code>{item.missingRevision}</code></p>
        </details>
        {confirm ? <>
            <button type="button" className="plugin-action mr-2" autoFocus disabled={!!saving} onClick={cancel}>Cancel</button>
            <button type="button" className="plugin-action plugin-error" disabled={!!saving} onClick={async () => {
                try { await update(item.id, () => RemoveLocalPlugin(item.id, item.missingRevision!)); }
                catch (err) { setError(err instanceof Error ? err.message : String(err)); }
            }}>Clear version history</button>
        </> : <button type="button" className="plugin-action" disabled={!!saving} onClick={() => setConfirm(true)}>Remove record…</button>}
        {error && <p className="plugin-error" role="alert">{error}</p>}
    </div>;
}

function CatalogAccess({ permissions, current }: { permissions: string[]; current?: PluginStatus }) {
    if (!current) return <span>
        {permissions.length ? <><span className="sr-only">Requested access </span>
            {permissions.map(key => permissionInfo(key).label).join(' · ')}</> : 'No permissions'}
    </span>;
    const changes = accessChanges(permissions, current).filter(grant => grant.change === 'New' || grant.change === 'Removed');
    if (!changes.length) return <span>Permissions unchanged</span>;
    return <>{changes.map(({ key, change, label }) => <span key={key}>
        <strong className={change === 'New' ? 'plugin-warning' : 'text-text'}>{change === 'New' ? 'Adds' : 'Removes'}</strong> {label}
    </span>)}</>;
}

interface CatalogProps {
    items: CatalogItem[];
    updates?: boolean;
    search?: boolean;
    review: ReviewRelease;
    manage: (id: string) => void;
}

export default function PluginCatalog({ items, updates, search, review, manage }: CatalogProps) {
    const { saving, plugins } = usePluginPreferences();
    const [query, setQuery] = useState('');
    const byId = new Map(plugins.map(plugin => [plugin.id, plugin]));
    const visible = items.filter(item => (!updates || item.updateVersion || item.missingRevision)
        && (search || updates || matchesCatalog(item, query)));
    const discover = !search && !updates;
    return (
        <div className="plugin-catalog">
            <div className="plugin-catalog-heading">
                <div>
                    <h4>{updates ? 'Updates and recovery' : 'Kubikles examples'}</h4>
                    <p>{updates ? 'Review each change before applying it.' : 'Included with Kubikles for offline use.'}</p>
                </div>
                {discover && <div className="plugin-filter">
                    <MagnifyingGlassIcon aria-hidden className="size-4" />
                    <input type="search" aria-label="Search plugins" placeholder="Find a tool, task or permission"
                        value={query} onChange={event => setQuery(event.target.value)}
                        data-escape-scope={query ? '' : undefined}
                        onKeyDown={event => {
                            if (event.key === 'Escape' && query) {
                                event.preventDefault();
                                event.stopPropagation();
                                setQuery('');
                            }
                        }} />
                    {!!query && <button type="button" aria-label="Clear plugin search" onClick={() => setQuery('')}>
                        <XMarkIcon aria-hidden className="size-4" /></button>}
                </div>}
            </div>
            {visible.length > 0 && <div className="catalog-list">
                {visible.map(item => {
                    const current = byId.get(item.id);
                    const local = current?.local;
                    const Icon = item.kind === 'wasm-tool' ? CommandLineIcon
                        : item.kind === 'issue-rule' ? ShieldCheckIcon : DocumentTextIcon;
                    const target = updates ? item.updateVersion : item.latest;
                    const release = item.releases.find(r => r.version === target);
                    const disabled = item.readOnlyReason || current?.readOnlyReason;
                    return <article key={item.id} className="catalog-item" aria-label={item.name}>
                        <span className="catalog-icon"><Icon className="size-5" aria-hidden /></span>
                        <div className="catalog-content">
                            <div className="catalog-title">
                                <h5>{item.name}</h5>
                                {release && <span>{updates && local?.version && 'v' + local.version + ' → '}v{release.version}</span>}
                                {local?.pinned && <span className="plugin-pin"><LockClosedIcon aria-hidden className="size-3.5" />Pinned to v{local.version}</span>}
                            </div>
                            {!item.missingRevision && <p>{updates ? release?.notes : item.summary}</p>}
                            {!item.missingRevision && <p className="catalog-meta">
                                <span>{item.category}</span>
                                {item.kind === 'wasm-tool' && <span>Executable</span>}
                                <CatalogAccess permissions={item.permissions ?? []} current={updates ? current : undefined} />
                            </p>}
                            {item.missingRevision && !disabled && <MissingRelease item={item} />}
                            {disabled && <p className="plugin-warning">{disabled}</p>}
                        </div>
                        {!item.missingRevision && <div className="catalog-actions">
                            {current && !updates ? <>
                                <span>{local?.version ? 'Installed v' + local.version : 'Imported manually'}</span>
                                <button type="button" className="plugin-action" onClick={() => manage(item.id)}>Manage</button>
                            </> : !disabled && (local?.pinned && current ? <PinButton plugin={current} />
                                : release && <button type="button" className="plugin-action plugin-primary" disabled={!!saving}
                                    onClick={() => review({ item, version: release.version, current })}>
                                    {updates ? 'Review update' : 'Review & install'}
                                </button>)}
                        </div>}
                    </article>;
                })}
            </div>}
            {!visible.length && discover && <p className="catalog-empty" role="status">
                No plugins match this search.
            </p>}
        </div>
    );
}

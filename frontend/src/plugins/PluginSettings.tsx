import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
    AdjustmentsHorizontalIcon, ArrowPathIcon, BoltIcon, ChevronRightIcon, CommandLineIcon, DevicePhoneMobileIcon,
    DocumentCheckIcon, ExclamationTriangleIcon, FolderIcon, LinkIcon, LockClosedIcon, MagnifyingGlassIcon, PlusIcon, PuzzlePieceIcon, ShieldCheckIcon, SparklesIcon,
} from '@heroicons/react/24/outline';
import { ALL_MENU_ITEMS, type MenuItemDef } from '~/constants/menuStructure';
import AddPluginPanel from './AddPluginPanel';
import DownloadActions from './DownloadActions';
import { LocalDetails, TechnicalDetails } from './LocalPluginDetails';
import type { PluginReview } from './localPluginSources';
import { AdvancedPluginSources, RemoveLocalPluginButton } from './LocalPluginManager';
import PluginCatalog, { VersionActions } from './PluginCatalog';
import PluginReviewPanel, { type ReleaseSelection } from './PluginReviewPanel';
import type { CatalogItem, ManagerState } from './usePluginManager';
import { usePluginPreferences, usePlugins } from './PluginHost';
import {
    contribution, disableEffect, matchingPlugins, matchesState, permissionInfo,
    pluginFilters, pluginSource, pluginState, versionLabel,
} from './pluginSettingsModel';
import type { PluginStatus } from './runtime';
import './PluginSettings.css';

const otherIcons = new Map<string, MenuItemDef['icon']>([
    ['ai', SparklesIcon], ['companion', DevicePhoneMobileIcon],
    ['cert-viewer', DocumentCheckIcon], ['helm', ALL_MENU_ITEMS.helmreleases.icon],
    ['pod-files', FolderIcon], ['ingress-forwarding', ALL_MENU_ITEMS.ingressforwards.icon],
    ['prometheus', ALL_MENU_ITEMS['metrics-overview'].icon], ['victoriametrics', ALL_MENU_ITEMS['metrics-overview'].icon],
]);

function moveSwitch(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const list = event.currentTarget.closest('.plugin-settings');
    if (!list) return;
    const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="switch"]:enabled'));
    buttons[buttons.indexOf(event.currentTarget) + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
}

function PluginRow({ plugin, expanded, toggle, sharedPolicy, onRemoved, item, review }: {
    plugin: PluginStatus;
    item?: CatalogItem;
    review: (candidate: ReleaseSelection | PluginReview) => void;
    expanded: boolean;
    toggle: () => void;
    sharedPolicy: string;
    onRemoved: () => void;
}) {
    const { saving, change, error } = usePluginPreferences();
    const { id, name, enabled, uiError, readOnlyReason } = plugin;
    const { active, pending, status, problem } = pluginState(plugin);
    const uid = useId();
    const Icon = plugin.local?.kind === 'wasm-tool' ? CommandLineIcon
        : plugin.local ? ALL_MENU_ITEMS[plugin.local.kind === 'issue-rule' ? 'issue-detector' : 'scratchpad'].icon
        : ALL_MENU_ITEMS[id]?.icon ?? otherIcons.get(id) ?? PuzzlePieceIcon;
    const grants = Object.entries(plugin.permissions ?? {}).map(([key, allowed], index) => ({
        key, allowed, detailId: uid + '-grant-' + index, ...permissionInfo(key),
    }));
    const failed = error?.id === id;
    const locked = !!readOnlyReason;
    const effect = disableEffect(id, plugin.local);
    const installed = item?.releases.find(r => r.version === plugin.local?.version && r.revision === plugin.local?.revision);
    const row = useRef<HTMLLIElement>(null);
    const [reviewImpact, setReviewImpact] = useState(false);
    const confirm = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        if (reviewImpact) confirm.current?.showModal();
    }, [reviewImpact]);
    const canToggle = !locked && (enabled || !uiError);
    const canEditGrants = !locked && !uiError;

    // Scroll only the row the user acted on, after its details or save
    // feedback have rendered. A search may expand many rows at once.
    function revealRow() {
        requestAnimationFrame(() => row.current?.scrollIntoView({ block: 'nearest' }));
    }

    async function save(permission?: string) {
        if (saving) return;
        await change(plugin, permission);
        revealRow();
    }

    return (
        <li ref={row} className="plugin-row" aria-label={name} data-expanded={expanded}>
            <div className="plugin-grid">
                <button type="button" className="plugin-name" data-plugin-id={id}
                    onClick={() => {
                        toggle();
                        if (!expanded) revealRow();
                    }}
                    aria-expanded={expanded} aria-controls={uid + '-details'}>
                    <ChevronRightIcon aria-hidden className={`size-3.5 shrink-0 ${expanded ? 'rotate-90' : ''}`} />
                    <Icon aria-hidden className="size-[18px] shrink-0" />
                    <span>{name}
                        {plugin.local && !plugin.local.version && <span className="plugin-version" aria-hidden>
                            {pluginSource(plugin)} · {plugin.local.revision.slice(0, 12)}
                        </span>}
                        {plugin.local?.version && <span className="plugin-version" aria-hidden>
                            {plugin.local.pinned ? 'Pinned · ' : ''}{versionLabel(plugin.local)}
                            {!plugin.local.pinned && item?.updateVersion && ' · Update available'}
                        </span>}
                    </span>
                </button>
                <span className="plugin-entry">{contribution(plugin)}</span>
                <div className="plugin-grants">
                    {!grants.length && <span className="plugin-no-grants" title="No configurable grants">—</span>}
                    {grants.map(({ key, allowed, label, detail, detailId }) => (
                        <label key={key} title={detail}>
                            <input type="checkbox" checked={allowed === true}
                                aria-describedby={detail ? detailId : undefined}
                                disabled={!canEditGrants} aria-disabled={!!saving || !canEditGrants}
                                onChange={() => save(key)} />
                            <span>{label}</span>
                        </label>
                    ))}
                </div>
                <span id={uid + '-status'} className={`plugin-state ${problem ? 'plugin-warning' : ''}`}>
                    {problem ? <ExclamationTriangleIcon aria-hidden className="size-4" />
                        : <span className={active ? 'plugin-dot is-active' : 'plugin-dot'} />}
                    <span className="sr-only">Currently </span>{status}
                </span>
                <div className="plugin-switch-cell">
                    {locked && <LockClosedIcon aria-hidden className="size-3.5" />}
                    {saving === id && <ArrowPathIcon aria-hidden className="size-3.5 motion-safe:animate-spin" />}
                    <button type="button" role="switch" className="plugin-switch"
                        aria-label={name} aria-checked={enabled}
                        aria-describedby={uid + '-status ' + uid + '-info'}
                        disabled={!canToggle} aria-disabled={!!saving || !canToggle}
                        onKeyDown={moveSwitch} onClick={event => {
                            if (saving) return;
                            if (enabled && active && plugin.live && effect) {
                                // WebKit doesn't focus buttons on a pointer click. Give the
                                // modal an explicit return target before showing the review.
                                event.currentTarget.focus({ preventScroll: true });
                                setReviewImpact(true);
                            } else void save();
                        }} />
                </div>
            </div>
            {reviewImpact && enabled && active && plugin.live && effect && <dialog className="workspace-dialog plugin-impact" data-escape-scope
                ref={confirm} onClose={() => setReviewImpact(false)} aria-labelledby={uid + '-question'} aria-describedby={uid + '-effect'}
                onCancel={event => { event.preventDefault(); event.stopPropagation(); confirm.current?.close(); }}>
                <header><h2 id={uid + '-question'}>Disable {name}?</h2></header>
                <div id={uid + '-effect'} className="p-4 text-sm">
                    <p>{effect}</p>
                    <p className="mt-2">Settings and grants are kept. You can enable {name} again here.</p>
                </div>
                <footer>
                    <button type="button" onClick={() => confirm.current?.close()}>Cancel</button>
                    <button type="button" className="workspace-primary" disabled={!!saving || !canToggle}
                        onClick={() => { confirm.current?.close(); void save(); }}>Disable plugin</button>
                </footer>
            </dialog>}
            <div id={uid + '-info'} className="plugin-notes">
                <span className="sr-only">{plugin.live ? 'Applies immediately.' : 'Applies after restart.'}</span>
                {plugin.local?.version && <span className="sr-only">{plugin.local.pinned ? 'Pinned to ' : ''}Version {plugin.local.version}</span>}
                {locked && <p className={sharedPolicy ? 'sr-only' : ''}>{readOnlyReason}</p>}
                {problem && <p role="alert" className="plugin-warning">{problem}
                    {uiError && plugin.active && ' The backend is still active.'}</p>}
                {pending && <p className="plugin-warning flex items-center gap-1.5" role="status">
                    <ArrowPathIcon className="size-3.5" aria-hidden />
                    <span>{enabled ? 'Restart to enable' : 'Restart to disable'}</span>
                    {!enabled && effect && <span>{effect}</span>}
                </p>}
                {failed && <p role="alert" className="plugin-error">{error.message}</p>}
                {saving === id && <span role="status" className="sr-only">Saving {name}…</span>}
            </div>
            <div id={uid + '-details'} className="plugin-details" hidden={!expanded}>
                <p className="text-text">{plugin.description}</p>
                {expanded && (plugin.local?.download ? <DownloadActions plugin={plugin} review={review} />
                    : item && <VersionActions plugin={plugin} item={item} review={review} />)}
                <dl>
                    <div><dt>Contributes</dt><dd>{contribution(plugin)}</dd></div>
                    <LocalDetails plugin={plugin} />
                    {installed && <div><dt>Release notes</dt><dd>{installed.notes}</dd></div>}
                    {!plugin.local && <div><dt>Source</dt><dd>Built into Kubikles · Updates with the app</dd></div>}
                    {effect && <div><dt>When disabled</dt><dd>{effect}</dd></div>}
                    {grants.map(({ key, label, detail, detailId }) => detail && (
                        <div key={key}><dt>{label}</dt><dd id={detailId}>{detail}</dd></div>
                    ))}
                </dl>
                {expanded && plugin.local && <>
                    <details className="plugin-technical">
                        <summary>Technical details</summary>
                        <dl><TechnicalDetails plugin={plugin} /></dl>
                    </details>
                    <RemoveLocalPluginButton plugin={plugin} onRemoved={onRemoved} />
                </>}
            </div>
        </li>
    );
}

const groups = [
    { title: 'From URL', hint: 'Select a plugin to check for updates', Icon: LinkIcon,
        includes: (p: PluginStatus) => !!p.local?.download },
    { title: 'Catalog', hint: 'Select a plugin to manage its version', Icon: ShieldCheckIcon,
        includes: (p: PluginStatus) => !!p.local?.version && !p.local.download },
    { title: 'Imported', hint: 'File and Git imports are updated manually', Icon: FolderIcon,
        includes: (p: PluginStatus) => !!p.local && !p.local.version },
    { title: 'Live', hint: 'Bundled · Changes apply immediately', Icon: BoltIcon,
        includes: (p: PluginStatus) => !p.local && p.live },
    { title: 'On restart', hint: 'Bundled · Changes apply next time Kubikles opens', Icon: ArrowPathIcon,
        includes: (p: PluginStatus) => !p.local && !p.live },
];

type Detail = 'advanced' | 'add' | ReleaseSelection | PluginReview;

export default function PluginSettings({ matches, clearSearch, desktop }: {
    matches?: string[];
    clearSearch?: () => void;
    desktop?: ManagerState;
}) {
    const { errors } = usePlugins();
    const { plugins, saving } = usePluginPreferences();
    const [query, setQuery] = useState('');
    const [source, setSource] = useState('');
    const [filter, setFilter] = useState('');
    const [showUpdates, setShowUpdates] = useState(false);
    const [detail, setDetail] = useState<Detail>();
    const [message, setMessage] = useState('');
    const [open, setOpen] = useState<string[]>([]);
    const [collapsed, setCollapsed] = useState<string[]>([]);
    const title = useRef<HTMLHeadingElement>(null);
    const trigger = useRef<HTMLButtonElement | null>(null);
    const focusAfterInstall = useRef<string>();
    const manager = desktop?.manager;
    const catalog = manager?.catalog ?? [];
    const updates = catalog.filter(item => item.updateVersion || item.missingRevision).length;

    // Search includes the offline examples without duplicating installed rows.
    const searching = !!matches && !matches.includes('*');
    const resultKey = matches?.join(',');
    useEffect(() => setCollapsed([]), [resultKey]);
    const expanded = (id: string) => searching ? !collapsed.includes(id) : open.includes(id);
    const toggle = (id: string) => (searching ? setCollapsed : setOpen)(ids =>
        ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id]);
    const scoped = query.trim() ? matchingPlugins(plugins, query, catalog) : undefined;
    const filtered = !searching && !!(scoped || source || filter);
    const visible = plugins.filter(p => searching ? matches.includes(p.id) :
        (!scoped || scoped.includes(p.id)) && (!source || pluginSource(p) === source) && matchesState(p, filter))
        .sort((a, b) => a.name.localeCompare(b.name));
    const discoveryIds = searching ? matches : (!filter && (!source || source === 'Catalog')) ? scoped : undefined;
    const discoveries = discoveryIds ? catalog.filter(item => discoveryIds.includes(item.id)
        && !plugins.some(p => p.id === item.id)) : [];
    const active = plugins.filter(p => pluginState(p).active).length;
    const pending = plugins.filter(p => pluginState(p).pending).length;
    const sharedPolicy = plugins.length && plugins.every(p => p.readOnlyReason === plugins[0].readOnlyReason)
        ? plugins[0].readOnlyReason : '';
    const hostErrors = errors.filter(message => !plugins.some(p => p.uiError === message));

    useEffect(() => {
        const id = focusAfterInstall.current;
        if (!id || searching || !open.includes(id)) return;
        const button = title.current?.closest('.plugin-settings')
            ?.querySelector<HTMLButtonElement>('[data-plugin-id="' + CSS.escape(id) + '"]');
        if (button) {
            focusAfterInstall.current = undefined;
            button.focus();
        }
    }, [open, searching, plugins]);

    function resetFilters() {
        setQuery('');
        setFilter('');
        setSource('');
    }

    function loaded(id?: string, notice = '') {
        resetFilters();
        clearSearch?.();
        setDetail(undefined);
        setShowUpdates(false);
        setMessage(notice);
        focusAfterInstall.current = id;
        if (id) setOpen(ids => [...ids.filter(item => item !== id), id]);
        else title.current?.focus();
    }

    function installed(plugin: PluginStatus) {
        const version = plugin.local?.version ? ' ' + versionLabel(plugin.local) : '';
        loaded(plugin.id, plugin.name + version + ' installed. Review permissions and enable it when ready.');
    }

    function closeDetail() {
        setDetail(undefined);
        requestAnimationFrame(() => {
            const button = trigger.current;
            if (button?.isConnected) button.focus();
            else title.current?.focus();
        });
    }

    return (
        <section aria-label="Plugins" className="plugin-settings">
            <header className="flex items-center justify-between gap-2 flex-wrap mb-1">
                <h3 ref={title} tabIndex={-1} className="text-xl font-semibold text-text">Plugins</h3>
                <p className="flex flex-wrap items-center gap-x-3 text-[13px] tabular-nums mr-auto" role="status">
                    {pending > 0 && <span className="plugin-warning">{pending} pending restart</span>}
                    {plugins.length > 0 && <span>{active} of {plugins.length} active</span>}
                </p>
                {desktop && <div className="plugin-actions" hidden={!!detail}>
                    {!searching && updates > 0 && <button type="button" className="plugin-action"
                        aria-expanded={showUpdates} onClick={() => setShowUpdates(value => !value)}>
                        <ArrowPathIcon className="size-4" aria-hidden />Updates ({updates})
                    </button>}
                    <button type="button" className="plugin-action" disabled={!!saving}
                        title="Import from a file or Git, open the plugins folder or rescan"
                        onClick={event => { trigger.current = event.currentTarget; setDetail('advanced'); }}>
                        <AdjustmentsHorizontalIcon className="size-4" aria-hidden />Advanced
                    </button>
                    <button type="button" className="plugin-action plugin-primary" disabled={!!saving || !!manager?.readOnlyReason}
                        title={manager?.readOnlyReason || 'Install from a URL or choose an offline example'}
                        onClick={event => { trigger.current = event.currentTarget; setDetail('add'); }}>
                        <PlusIcon className="size-4" aria-hidden />Add plugin
                    </button>
                </div>}
            </header>
            {detail === 'advanced' ? <AdvancedPluginSources onCancel={closeDetail} onInstalled={installed}
                folder={manager?.folder} readOnlyReason={manager?.readOnlyReason} onRescan={() => loaded(undefined, 'Plugins folder rescanned.')} />
                : detail === 'add' ? <AddPluginPanel onCancel={closeDetail} onInstalled={installed}
                    items={catalog.filter(item => !!item.latest)} manage={loaded} />
                    : detail && <PluginReviewPanel {...('item' in detail ? { release: detail } : { manual: detail })}
                        onBack={closeDetail} onCancel={closeDetail} onInstalled={installed} />}
            <div hidden={!!detail} onClick={event => {
                if (event.target instanceof Element) trigger.current = event.target.closest('button');
                setMessage('');
            }}>
                {hostErrors.map(message => <p role="alert" className="mb-3 text-sm plugin-error" key={message}>{message}</p>)}
                {desktop?.error && <div className="plugin-feedback plugin-error" role="alert">
                    {desktop.error} <button type="button" className="plugin-action" onClick={desktop.refresh}>Retry</button>
                </div>}
                {manager?.problems?.map(problem => <p key={problem} role="alert" className="plugin-feedback plugin-warning">{problem}</p>)}
                {message && <p role="status" className="plugin-feedback text-text">{message}</p>}
                <div>
                    {!searching && <div className="plugin-find">
                        <label className="plugin-filter">
                            <MagnifyingGlassIcon className="size-4 shrink-0" aria-hidden />
                            <input type="search" aria-label="Find plugins" placeholder="Find by task, page or permission…"
                                value={query} onChange={event => setQuery(event.currentTarget.value)}
                                data-escape-scope={query ? '' : undefined}
                                onKeyDown={event => {
                                    if (event.key === 'Escape' && query) {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        setQuery('');
                                    }
                                }} />
                        </label>
                        <select aria-label="Plugin source" value={source} onChange={event => setSource(event.currentTarget.value)}>
                            <option value="">All sources</option>
                            {['Bundled', 'URL', 'Catalog', 'File', 'Git'].map(value => <option key={value}>{value}</option>)}
                        </select>
                        <select aria-label="Plugin status" value={filter} onChange={event => setFilter(event.currentTarget.value)}>
                            <option value="">All states</option>
                            {pluginFilters.map(value => <option key={value}>{value}</option>)}
                        </select>
                        {filtered ? <>
                            <button className="plugin-back" type="button" onClick={resetFilters}>Clear filters</button>
                            <span role="status">{visible.length} installed · {discoveries.length} available</span>
                        </> : plugins.some(plugin => !plugin.readOnlyReason) && <span className="ml-auto">Changes save automatically</span>}
                    </div>}
                    {!searching && showUpdates && updates > 0 &&
                        <PluginCatalog items={catalog} updates review={setDetail} manage={loaded} />}
                    {!!discoveries.length &&
                        <PluginCatalog items={discoveries} search review={setDetail} manage={loaded} />}
                    {!visible.length && !hostErrors.length && !discoveries.length && <p className="py-6 text-sm text-center">
                        {(searching || filtered) ? 'No matching plugins.' : 'No plugins available.'}
                    </p>}
                    {visible.length > 0 && <>
                        {sharedPolicy && !message && <p className="mt-1 mb-3 text-[13px] flex flex-wrap gap-x-3 items-center">
                            <span className="inline-flex items-center gap-1.5 text-text">
                                <LockClosedIcon aria-hidden className="size-4" />{sharedPolicy}
                            </span>
                            Select a plugin to inspect its settings and permissions.
                        </p>}
                        <div className="plugin-list">
                            <div className="plugin-grid plugin-columns" aria-hidden>
                                <span>Plugin</span><span className="plugin-entry">Contributes</span><span>Permissions</span><span>Active now</span><span className="text-center">Enabled</span>
                            </div>
                            {groups.map(({ title, hint, Icon, includes }) => {
                                const rows = visible.filter(includes);
                                if (!rows.length) return null;
                                return (
                                    <section key={title} aria-label={title}>
                                        <h4 className="plugin-group">
                                            <Icon aria-hidden className="size-4" />
                                            <span className="font-semibold text-text">{title}</span>
                                            <span>{hint}</span>
                                        </h4>
                                        <ul>{rows.map(plugin => (
                                            <PluginRow key={plugin.id + (plugin.local?.revision ?? '')} plugin={plugin} sharedPolicy={sharedPolicy}
                                                item={plugin.local?.download ? undefined : catalog.find(item => item.id === plugin.id)} review={setDetail}
                                                onRemoved={() => {
                                                    setOpen(ids => ids.filter(id => id !== plugin.id));
                                                    loaded(undefined, plugin.name + ' removed.');
                                                }}
                                                expanded={expanded(plugin.id)} toggle={() => toggle(plugin.id)} />
                                        ))}</ul>
                                    </section>
                                );
                            })}
                        </div>
                    </>}
                </div>
            </div>
        </section>
    );
}

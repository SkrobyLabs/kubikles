import { RoutingImpact } from '~/components/shared/inspection/ForwardImpact';
import React, { useEffect, useRef, useState } from 'react';
import {
    ArrowsRightLeftIcon, CheckCircleIcon, ExclamationTriangleIcon, MagnifyingGlassIcon,
    PencilSquareIcon, PlusIcon, TrashIcon,
} from '@heroicons/react/24/outline';
import { useK8s, useUI } from '~/context';
import { useIngressForward } from '~/hooks/useIngressForward';
import { usePluginPermission } from '~/plugins/PluginHost';
import { useIngressForwardProfiles, type IngressForwardProfile } from '~/hooks/useIngressForwardProfiles';
import { isWindowsPlatform } from '~/utils/platform';
import { domainConflict, forwardingErrorHelp, isForwardActive } from './forwarding';
import IngressForwardProfileDialog from './IngressForwardProfileDialog';

const buttonClass = 'rounded border border-border px-3 py-1.5 text-sm font-medium hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50';
const iconClass = 'rounded p-2 text-gray-300 hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40';
const statusLabels: Record<string, string> = {
    starting: 'Starting…', running: 'Running', stopped: 'Stopped', reconnecting: 'Reconnecting…', stopping: 'Stopping…', error: 'Error',
};

function matchesSearch(profile: IngressForwardProfile, term: string) {
    return !term || [profile.label, profile.context, profile.controller.namespace + '/' + profile.controller.name, ...profile.domains, profile.status, profile.cleanupPending ? 'cleanup pending' : '', String(profile.controller.httpPort), String(profile.controller.httpsPort)]
        .some(value => value.toLowerCase().includes(term));
}

export default function IngressForwardList() {
    const { pendingSearch, consumePendingSearch } = useUI();
    const allowedToStart = usePluginPermission('ingress-forwarding', 'ingress.forward.start');
    const legacy = useIngressForward();
    const { currentContext, contexts } = useK8s();
    const { profiles, capabilities, loading, error, pending, pendingStarts, pendingStops, save, start, stop, remove, cleanupDNS, refresh } = useIngressForwardProfiles();
    const [contextFilter, setContextFilter] = useState('');
    const [query, setQuery] = useState('');
    const [editing, setEditing] = useState<IngressForwardProfile | null | undefined>(undefined);
    const [removing, setRemoving] = useState<IngressForwardProfile | null>(null);
    const [removeError, setRemoveError] = useState('');
    const [notice, setNotice] = useState('');
    const [revealId, setRevealId] = useState('');
    const savedRow = useRef<HTMLLIElement>(null);
    const contextOptions = [...new Set([...contexts, ...profiles.map(profile => profile.context)])].sort();
    const term = query.trim().toLowerCase();
    const visible = profiles.filter(profile => (!contextFilter || profile.context === contextFilter)
        && matchesSearch(profile, term));

    // Ingresses hands off the saved ID. Reveal that exact row, even when
    // several clusters have profiles with the same label.
    useEffect(() => {
        if (!pendingSearch) return;
        const { search, autoOpen } = consumePendingSearch();
        if (autoOpen && search) setRevealId(search);
        else if (search) setQuery(search);
    }, [pendingSearch, consumePendingSearch]);

    useEffect(() => {
        if (!revealId || editing !== undefined || loading) return;
        const row = savedRow.current;
        if (!row && !error) return;
        // Focus the non-actionable row. Pressing Enter again must never start
        // a profile which was only saved or cancel a start in progress.
        row?.focus({ preventScroll: true });
        row?.scrollIntoView({ block: 'nearest' });
        setRevealId('');
    }, [editing, loading, error, profiles, revealId]);

    const running = profiles.filter(profile => profile.status === 'running').length;
    const canResetDNS = capabilities?.supported && !loading && pending.size === 0 && !profiles.some(isForwardActive);
    const canStart = allowedToStart && !legacy.isActive && capabilities?.supported && !capabilities.reason && !pending.has('cleanup-dns');
    const act = async (action: () => Promise<unknown>, success = '') => {
        setNotice('');
        try { await action(); setNotice(success); } catch { /* The hook reconciles state and surfaces the error. */ }
    };
    const confirmRemove = async () => {
        if (!removing || pending.has(removing.id)) return;
        setRemoveError('');
        try {
            await remove(removing.id);
            setNotice(`Removed “${removing.label || removing.context}”.`);
            setRemoving(null);
        } catch (err) { setRemoveError(String(err)); }
    };
    const saveProfile = async (draft: IngressForwardProfile) => {
        const saved = await save(draft);
        if (contextFilter && contextFilter !== saved.context) setContextFilter('');
        if (!matchesSearch(saved, term)) setQuery('');
        setRevealId(saved.id);
        setNotice(`Saved “${saved.label || saved.context}”.`);
        return saved;
    };
    const errorInRow = !!error && visible.some(profile => profile.error && (error.endsWith(profile.error) || profile.error.endsWith(error)));
    const clearFilters = () => { setQuery(''); setContextFilter(''); };
    const windows = isWindowsPlatform();

    return <div className="h-full min-w-0 overflow-y-auto text-gray-200 [overflow-wrap:anywhere] [&_:focus-visible]:outline [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-primary">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface px-5 py-4">
            <div>
                <h1 className="text-lg font-semibold">Ingress forwards</h1>
                <p className="text-sm text-gray-400" aria-live="polite">{loading ? 'Loading ingress forwards…' : `${running} running · ${profiles.length} saved across all clusters`}</p>
            </div>
            <button className="flex items-center gap-1.5 rounded border border-transparent ingress-primary px-3 py-2 text-sm font-medium"
                aria-haspopup="dialog" onClick={() => setEditing(null)}><PlusIcon className="h-4 w-4" />Add ingress forward</button>
        </header>
        <div className="space-y-4 p-5">
            {legacy.isActive && <div className="flex flex-wrap items-center gap-3 rounded border border-border bg-surface p-3 text-sm">
                <div className="min-w-0 flex-1">
                    <p>Legacy forward in <strong>{legacy.state.context}</strong>. Stop it before starting a wildcard forward.</p>
                    {legacy.state.hostnames?.length > 0 && <details className="text-xs mt-1">
                        <summary className="inspection-link cursor-pointer">Managed hosts file entries · {legacy.state.hostnames.length}</summary>
                        {legacy.state.hostnames.map(host => <div key={host}><code>{host}</code> · remove on stop</div>)}
                    </details>}
                    {(legacy.error || legacy.state.error) && <p role="alert" className="text-error">{legacy.error?.message || legacy.state.error}</p>}
                </div>
                <button className={buttonClass} disabled={legacy.loading || legacy.state.status === 'starting'} onClick={() => act(legacy.stop)}>
                    {legacy.state.status === 'error' ? 'Retry hosts cleanup' : 'Stop legacy forward'}
                </button>
            </div>}
            {!allowedToStart && <p role="status" className="rounded border border-border bg-surface p-3 text-sm">
                Starting forwards is off in Settings → Plugins → Ingress Forwarding. You can still manage profiles, stop forwards and clean up DNS.
            </p>}
            {capabilities && (!capabilities.supported || capabilities.reason) && <p role={capabilities.supported ? 'alert' : 'status'} className="rounded border border-border bg-surface p-3 text-sm">
                {capabilities.reason || 'Use the macOS or Windows desktop app to start wildcard forwards.'}
                {!capabilities.supported && ' You can still manage saved profiles here.'}
            </p>}
            {profiles.length > 0 && <div className="flex flex-wrap items-center gap-3">
                <label className="relative min-w-0 flex-[1_1_16rem]">
                    <MagnifyingGlassIcon className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
                    <input type="search" aria-label="Search ingress forwards" className="w-full min-w-0 py-1.5 pl-8"
                        placeholder="Search names or domains" value={query} onChange={event => setQuery(event.target.value)} />
                </label>
                <label className="flex min-w-0 items-center gap-2 text-sm text-gray-300">Cluster
                    <select className="min-w-0 max-w-[16rem] truncate rounded border border-border bg-background py-1.5 pl-2 pr-8" value={contextFilter} onChange={event => setContextFilter(event.target.value)}>
                        <option value="">All clusters</option>
                        {contextOptions.map(context => <option key={context} value={context}>{context}</option>)}
                    </select>
                </label>
            </div>}
            {error && !errorInRow && !removing && editing === undefined && <div role="alert" className="flex flex-wrap items-center gap-2 rounded border border-border p-3 text-sm">
                <ExclamationTriangleIcon className="h-5 w-5 shrink-0 text-warning" />
                <p className="min-w-0 flex-1">{error}</p>
                {!capabilities && <button className={buttonClass} onClick={() => void refresh()}>Try again</button>}
            </div>}
            {notice && !error && <p role="status" className="flex items-center gap-2 text-sm"><CheckCircleIcon className="h-4 w-4 shrink-0 text-success" />{notice}</p>}
            {!loading && (profiles.length === 0 ? <section className="mx-auto flex max-w-md flex-col items-center gap-2 py-8 text-center">
                <ArrowsRightLeftIcon className="mb-1 h-8 w-8 text-gray-400" />
                <h2 className="font-semibold">Reach ingresses by their usual names</h2>
                <p className="text-sm leading-relaxed text-gray-400">Add a forward to discover a cluster’s controller and domains. Start it to send a domain like <code>dev.example.com</code> and all its subdomains to that cluster.</p>
            </section> : visible.length === 0 ? <div className="space-y-3 py-8 text-center text-sm">
                <p role="status">No forwards match these filters.</p>
                <button className={buttonClass} onClick={clearFilters}>Clear filters</button>
            </div> : <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
                {visible.map(profile => {
                    const busy = pending.has(profile.id);
                    const starting = pendingStarts.has(profile.id) || profile.status === 'starting';
                    const stopping = pendingStops.has(profile.id) || profile.status === 'stopping';
                    const needsStop = starting || stopping || isForwardActive(profile) || profile.cleanupPending;
                    const canCancel = starting && !stopping;
                    const status = stopping ? 'stopping' : starting ? 'starting' : profile.status || 'stopped';
                    const name = profile.label || profile.context;
                    const domains = term ? [...profile.domains, profile.status, profile.cleanupPending ? 'cleanup pending' : '', String(profile.controller.httpPort), String(profile.controller.httpsPort)].sort((a, b) => Number(b.includes(term)) - Number(a.includes(term))) : profile.domains;
                    const conflict = needsStop ? '' : domainConflict(profile.id, profile.domains, profiles);
                    const statusColor = status === 'running' ? 'text-success' : profile.cleanupPending || status === 'error' ? 'text-error'
                        : status === 'stopped' ? 'text-gray-400' : 'text-warning';
                    const stopAction = stopping ? 'Stopping…' : canCancel ? 'Cancel' : profile.cleanupPending ? 'Retry cleanup' : 'Stop';
                    const help = profile.error && forwardingErrorHelp(profile.error);
                    return <li key={profile.id} ref={profile.id === revealId ? savedRow : undefined}
                        tabIndex={-1} className="space-y-2 px-4 py-3 focus:bg-surface-light focus-visible:-outline-offset-2">
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                            <div className="min-w-0 flex-[1_1_14rem]">
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                    <h2 className="text-sm font-semibold text-gray-100">{name}</h2>
                                    <span role="status" className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-300">
                                        <span className={`h-2 w-2 rounded-full bg-current ${statusColor}`} />
                                        {profile.cleanupPending && !stopping ? 'Cleanup required' : statusLabels[status] || status}
                                    </span>
                                </div>
                                {name !== profile.context && <p className="mt-1 text-xs text-gray-300">{profile.context}</p>}
                                <p className="mt-1 text-xs text-gray-400">{profile.controller.namespace}/{profile.controller.name}</p>
                                <p className="mt-0.5 text-xs text-gray-400">HTTP {profile.controller.httpPort || 'off'} · HTTPS {profile.controller.httpsPort || 'off'}</p>
                            </div>
                            <div className="min-w-0 flex-[1_1_12rem] space-y-1 text-xs">
                                <p className="text-gray-400">Domains and subdomains</p>
                                {domains.slice(0, 2).map(domain => <code key={domain} className="block text-gray-200">{domain}</code>)}
                                {domains.length > 2 && <details>
                                    <summary className="cursor-pointer text-gray-300 underline underline-offset-2">{domains.length - 2} more {domains.length === 3 ? 'domain' : 'domains'}</summary>
                                    {domains.slice(2).map(domain => <code key={domain} className="mt-1 block">{domain}</code>)}
                                </details>}
                            </div>
                            <div className="flex flex-wrap items-center gap-1">
                                {needsStop ?
                                    <button disabled={stopping || (busy && !canCancel)} aria-label={`${stopAction} ${name}`} className={`${buttonClass} mr-1 min-w-20`}
                                        onClick={() => act(() => stop(profile.id))}>{stopAction}</button> :
                                    <button disabled={busy || !canStart || !!conflict} title={conflict || capabilities?.reason || undefined} aria-label={`Start ${name}`}
                                        className="mr-1 min-w-20 rounded border border-transparent ingress-primary px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
                                        onClick={() => act(() => start(profile.id))}>Start</button>}
                                <button disabled={busy || needsStop} className={iconClass} aria-label={`Edit ${name}`} title={needsStop ? 'Stop before editing' : 'Edit forward'}
                                    onClick={() => setEditing(profile)}><PencilSquareIcon className="h-4 w-4" /></button>
                                <button disabled={busy} aria-label={`Remove ${name}`} className={`${iconClass} hover:text-error`} title="Remove forward"
                                    onClick={() => { setRemoveError(''); setRemoving(profile); }}><TrashIcon className="h-4 w-4" /></button>
                            </div>
                        </div>
                        <details open={profile.cleanupPending || !!conflict}>
                        <summary className="inspection-link cursor-pointer">
                            {profile.cleanupPending ? 'Review pending DNS cleanup' : conflict ? 'Compare competing listeners' : 'Local routing and DNS'}
                        </summary>
                        <RoutingImpact profile={profile} profiles={profiles} />
                    </details>
                    {conflict && <p className="text-sm text-gray-300">{conflict}</p>}
                        {profile.error && !starting && !stopping && <div role="alert" className="border-l-2 border-error pl-3 text-sm">
                            {help ? <><p>{help}</p><details className="mt-1 text-xs text-gray-400">
                                <summary className="cursor-pointer">Technical details</summary>{profile.error}
                            </details></> : <p>{profile.error}</p>}
                        </div>}
                    </li>;
                })}
            </ul>)}
            {capabilities?.supported && <p className="text-xs leading-relaxed text-gray-400">
                Start and Stop may ask for administrator approval to update local DNS. {windows
                    ? 'Windows uses PowerShell to update DNS rules for this computer. Keep ports 53, 80 and 443 free.'
                    : 'Keep local ports 80 and 443 free.'} Stop keeps the saved profile.
            </p>}
            <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
                <button disabled={!canResetDNS} onClick={() => act(cleanupDNS, 'Local DNS cleanup complete.')} className={buttonClass}>
                    {pending.has('cleanup-dns') ? 'Cleaning up…' : 'Reset local DNS'}
                </button>
                <p className="min-w-0 flex-[1_1_15rem] text-xs text-gray-400">Remove only Kubikles DNS settings left by an interrupted session. Stop all forwards first.</p>
            </div>
        </div>
        {editing !== undefined && <IngressForwardProfileDialog profile={editing || undefined} initialContext={contextFilter || currentContext} contexts={contextOptions}
            profiles={profiles} onSave={saveProfile} onStart={canStart ? id => void act(() => start(id)) : undefined} onClose={() => setEditing(undefined)} />}
        {removing && <dialog ref={node => { if (node && !node.open) node.showModal(); }} aria-labelledby="remove-ingress-profile-title"
            className="w-full max-w-md space-y-4 rounded-lg border border-border bg-surface p-5 text-gray-200 backdrop:bg-black/60"
            onCancel={event => { event.preventDefault(); if (!pending.has(removing.id)) setRemoving(null); }}>
            <h2 id="remove-ingress-profile-title" className="text-lg font-semibold">Remove ingress forward</h2>
            <p className="text-sm text-gray-300">Delete the saved forward “{removing.label || removing.context}”? {isForwardActive(removing) && 'This also stops its traffic. '}Other forwards will keep running.</p>
            {removeError && <p role="alert" className="border-l-2 border-error pl-3 text-sm">{removeError}</p>}
            <div className="flex justify-end gap-3">
                <button disabled={pending.has(removing.id)} onClick={() => setRemoving(null)} className={buttonClass}>Cancel</button>
                <button disabled={pending.has(removing.id)} className="rounded border border-transparent bg-red-600 px-3 py-2 text-sm text-white disabled:opacity-50" onClick={confirmRemove}>Remove forward</button>
            </div>
        </dialog>}
    </div>;
}

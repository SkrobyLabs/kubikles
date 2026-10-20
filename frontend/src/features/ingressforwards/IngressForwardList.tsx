import React, { useState } from 'react';
import { useK8s } from '~/context';
import { useIngressForwardProfiles, type IngressForwardProfile } from '~/hooks/useIngressForwardProfiles';
import IngressForwardProfileDialog from './IngressForwardProfileDialog';

export default function IngressForwardList() {
    const { currentContext, contexts } = useK8s();
    const { profiles, capabilities, loading, error, pending, pendingStarts, pendingStops, save, start, stop, remove, cleanupDNS } = useIngressForwardProfiles();
    const [contextFilter, setContextFilter] = useState('');
    const [editing, setEditing] = useState<IngressForwardProfile | null | undefined>(undefined);
    const [removing, setRemoving] = useState<IngressForwardProfile | null>(null);
    const [removeError, setRemoveError] = useState('');
    const contextOptions = [...new Set([...contexts, ...profiles.map(profile => profile.context)])].sort();
    const visible = profiles.filter(profile => !contextFilter || profile.context === contextFilter);
    const canResetDNS = capabilities?.supported && !loading && pending.size === 0
        && !profiles.some(profile => profile.active || ['starting', 'running', 'reconnecting', 'stopping'].includes(profile.status));
    const act = async (action: () => Promise<unknown>) => { try { await action(); } catch { /* Hook displays the failure. */ } };
    const confirmRemove = async () => {
        if (!removing || pending.has(removing.id)) return;
        setRemoveError('');
        try { await remove(removing.id); setRemoving(null); } catch (err) { setRemoveError(String(err)); }
    };

    return <div className="flex h-full flex-col text-text">
        <div className="border-b border-border bg-surface px-5 py-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-lg font-semibold">Manage ingress forwards</h1>
                <button className="rounded bg-primary px-3 py-2 text-sm text-white" onClick={() => setEditing(null)}>Add ingress forward</button>
            </div>
            <p className="text-sm text-gray-400">Manage every cluster without changing your selected Kubernetes context. Domain suffixes include their apex and all subdomains.</p>
            <label className="flex items-center gap-2 text-sm text-gray-300">Cluster
                <select className="rounded border border-border bg-background px-2 py-1.5" value={contextFilter} onChange={event => setContextFilter(event.target.value)}>
                    <option value="">All clusters</option>
                    {contextOptions.map(context => <option key={context} value={context}>{context}</option>)}
                </select>
            </label>
        </div>
        <div className="flex-1 overflow-auto p-5 space-y-4">
            {capabilities && (!capabilities.supported || capabilities.reason) && <p role={capabilities.supported ? 'alert' : 'status'} className="rounded border border-yellow-700/50 bg-yellow-900/10 p-3 text-sm text-yellow-300">
                {capabilities.reason || 'Wildcard ingress forwarding currently supports macOS. Linux and Windows support is planned.'}
                {!capabilities.supported && ' Saved profiles can still be managed here.'}
            </p>}
            {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
            {loading ? <p role="status" className="text-sm text-gray-400">Loading ingress forwards…</p> : visible.length === 0 ?
                <p className="text-sm text-gray-400">No ingress forwards{contextFilter ? ' for this cluster' : ' saved'}. Add a cluster and its domain suffixes to get started.</p> :
                <div className="overflow-x-auto"><table className="w-full text-left text-sm">
                    <thead className="border-b border-border text-gray-400"><tr>{['Forward', 'Cluster', 'Controller', 'Domain suffixes', 'Status', 'Actions'].map(title => <th key={title} className="px-3 py-2 font-medium">{title}</th>)}</tr></thead>
                    <tbody>{visible.map(profile => {
                        const busy = pending.has(profile.id);
                        const starting = pendingStarts.has(profile.id);
                        const stopping = pendingStops.has(profile.id);
                        const live = starting || stopping || profile.active || ['starting', 'running', 'reconnecting', 'stopping'].includes(profile.status);
                        const needsStop = live || profile.cleanupPending;
                        const canCancel = starting && !stopping;
                        const status = stopping ? 'stopping' : starting && profile.status === 'stopped' ? 'starting' : profile.status || 'stopped';
                        return <tr key={profile.id} className="border-b border-border align-top">
                            <td className="px-3 py-3 font-medium">{profile.label || profile.context}</td>
                            <td className="px-3 py-3 break-all">{profile.context}</td>
                            <td className="px-3 py-3"><span className="break-all">{profile.controller.namespace}/{profile.controller.name}</span>
                                <p className="text-xs text-gray-500">HTTP {profile.controller.httpPort || 'off'} · HTTPS {profile.controller.httpsPort || 'off'}</p>
                            </td>
                            <td className="px-3 py-3 font-mono text-xs">{profile.domains.map(domain => <div key={domain}>{domain} + *.{domain}</div>)}</td>
                            <td className="px-3 py-3">
                                <span className={status === 'running' ? 'text-green-400' : profile.error ? 'text-red-400' : 'text-gray-400'}>{status}</span>
                                {profile.cleanupPending && <p className="text-xs text-yellow-400">Cleanup required</p>}
                                {profile.error && <p className="max-w-sm text-xs text-red-400 break-words">{profile.error}</p>}
                            </td>
                            <td className="px-3 py-3"><div className="flex flex-wrap gap-2">
                                {needsStop ?
                                    <button disabled={busy && !canCancel} aria-label={`Stop ${profile.label || profile.context}`} className="text-red-400 disabled:opacity-50" onClick={() => act(() => stop(profile.id))}>{stopping ? 'Stopping…' : canCancel ? 'Cancel' : profile.cleanupPending ? 'Retry cleanup' : 'Stop'}</button> :
                                    <button disabled={busy || pending.has('cleanup-dns') || !capabilities?.supported} title={!capabilities?.supported ? capabilities?.reason : undefined} aria-label={`Start ${profile.label || profile.context}`}
                                        className="text-blue-400 disabled:opacity-50" onClick={() => act(() => start(profile.id))}>Start</button>}
                                <button disabled={busy || needsStop} className="text-gray-300 disabled:opacity-50" title={needsStop ? 'Stop this forward before editing it.' : undefined} onClick={() => setEditing(profile)}>Edit</button>
                                <button disabled={busy} aria-label={`Remove ${profile.label || profile.context}`} className="text-gray-300 disabled:opacity-50" onClick={() => { setRemoveError(''); setRemoving(profile); }}>Remove</button>
                            </div></td>
                        </tr>;
                    })}</tbody>
                </table></div>}
            <p className="text-xs text-gray-500">Stop keeps a saved profile. Remove stops forwarding and deletes the profile. Profiles start only when you choose Start.</p>
            <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
                <button disabled={!canResetDNS} onClick={() => act(cleanupDNS)} className="rounded border border-border px-3 py-1.5 text-sm text-gray-300 disabled:opacity-50">Reset local DNS</button>
                <p className="text-xs text-gray-500">Remove DNS settings left by an interrupted session. Stop all ingress forwards first.</p>
            </div>
        </div>
        {editing !== undefined && <IngressForwardProfileDialog profile={editing || undefined} initialContext={currentContext} contexts={contextOptions} onSave={save} onClose={() => setEditing(undefined)} />}
        {removing && <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4">
            <div role="dialog" aria-modal="true" aria-labelledby="remove-ingress-profile-title" className="w-full max-w-md rounded-lg border border-border bg-surface p-5 space-y-4">
                <h2 id="remove-ingress-profile-title" className="text-lg font-semibold">Remove ingress forward</h2>
                <p className="text-sm text-gray-300">Stop forwarding and remove “{removing.label || removing.context}”? Other clusters will keep forwarding.</p>
                {removeError && <p role="alert" className="text-sm text-red-400">{removeError}</p>}
                <div className="flex justify-end gap-3">
                    <button disabled={pending.has(removing.id)} onClick={() => setRemoving(null)}>Cancel</button>
                    <button disabled={pending.has(removing.id)} className="rounded bg-red-600 px-3 py-2 text-sm text-white disabled:opacity-50" onClick={confirmRemove}>Remove forward</button>
                </div>
            </div>
        </div>}
    </div>;
}

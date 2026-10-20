import React, { useEffect, useRef, useState } from 'react';
import { DiscoverIngressForwardProfile } from 'wailsjs/go/app/App';
import type { IngressForwardProfile, IngressProfileController } from '~/hooks/useIngressForwardProfiles';

export function parseIngressDomains(value: string): string[] {
    return [...new Set(value.split(/[\s,;]+/).map(domain =>
        domain.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, ''),
    ).filter(Boolean))];
}

const inputClass = 'w-full rounded border border-border bg-background px-3 py-2 text-sm text-text';

export default function IngressForwardProfileDialog({ profile, initialContext, contexts, onSave, onClose }: {
    profile?: IngressForwardProfile;
    initialContext: string;
    contexts: string[];
    onSave: (profile: IngressForwardProfile) => Promise<unknown>;
    onClose: () => void;
}) {
    const [draft, setDraft] = useState<IngressForwardProfile>(() => profile || {
        id: '', label: '', context: initialContext,
        controller: { namespace: '', name: '', type: 'other', httpPort: 80, httpsPort: 443 },
        domains: [], status: 'stopped', active: false, cleanupPending: false,
    });
    const [domainsText, setDomainsText] = useState(profile?.domains.join('\n') || '');
    const [suggestions, setSuggestions] = useState<string[]>([]);
    const [discoveredHosts, setDiscoveredHosts] = useState<string[]>([]);
    const [discovering, setDiscovering] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const requestRef = useRef(0);
    const savingRef = useRef(false);
    const dialogRef = useRef<HTMLDivElement>(null);
    const controller = draft.controller;
    const domains = parseIngressDomains(domainsText);
    const validPort = (port: number) => Number.isInteger(port) && port >= 0 && port <= 65535;
    const valid = !!draft.context.trim() && !!controller.namespace.trim() && !!controller.name.trim()
        && domains.length > 0 && validPort(controller.httpPort) && validPort(controller.httpsPort)
        && (controller.httpPort > 0 || controller.httpsPort > 0);

    useEffect(() => {
        const previousFocus = document.activeElement as HTMLElement | null;
        dialogRef.current?.focus();
        return () => { ++requestRef.current; previousFocus?.focus?.(); };
    }, []);

    const updateController = (changes: Partial<IngressProfileController>) => {
        ++requestRef.current;
        setDiscovering(false);
        setDraft(current => ({ ...current, controller: { ...current.controller, ...changes } }));
    };
    const discover = async () => {
        if (!draft.context.trim() || discovering) return;
        const request = ++requestRef.current;
        setDiscovering(true); setError('');
        try {
            const result = await DiscoverIngressForwardProfile(draft.context.trim()) as {
                controller?: IngressProfileController; hostnames: string[]; domains: string[];
            };
            if (request !== requestRef.current) return;
            if (result.controller) setDraft(current => ({ ...current, controller: result.controller! }));
            setSuggestions(result.domains || []);
            setDiscoveredHosts(result.hostnames || []);
            if (!result.controller) setError('No controller detected. Enter the controller service manually.');
        } catch (err) {
            if (request === requestRef.current) setError(String(err));
        } finally {
            if (request === requestRef.current) setDiscovering(false);
        }
    };
    const save = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!valid || savingRef.current || discovering) return;
        savingRef.current = true; setSaving(true); setError('');
        try {
            await onSave({
                ...draft, label: draft.label.trim(), context: draft.context.trim(), domains,
                controller: { ...controller, namespace: controller.namespace.trim(), name: controller.name.trim() },
            });
            onClose();
        } catch (err) {
            setError(String(err));
        } finally { savingRef.current = false; setSaving(false); }
    };

    return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4">
        <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="ingress-profile-title"
            className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-lg border border-border bg-surface p-5 shadow-xl"
            onKeyDown={event => {
                if (event.key === 'Escape' && !saving) { event.stopPropagation(); onClose(); }
                if (event.key === 'Tab') {
                    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled)'));
                    const first = controls[0]; const last = controls[controls.length - 1];
                    if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) { event.preventDefault(); last?.focus(); }
                    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
                }
            }}>
            <h2 id="ingress-profile-title" className="text-lg font-semibold text-text">{profile ? 'Edit ingress forward' : 'Add ingress forward'}</h2>
            <p className="mt-1 text-sm text-gray-400">Save a cluster and its domain suffixes, then start forwarding from the list.</p>
            <form onSubmit={save} className="mt-4 space-y-4">
                <fieldset disabled={saving} className="space-y-4">
                    <label className="block text-sm text-gray-300">Label
                        <input className={inputClass} value={draft.label} onChange={event => setDraft({ ...draft, label: event.target.value })} placeholder="Development cluster" />
                    </label>
                    <label className="block text-sm text-gray-300">Kubernetes context
                        <input className={inputClass} list="ingress-profile-contexts" value={draft.context} required onChange={event => {
                            ++requestRef.current; setDiscovering(false); setSuggestions([]); setDiscoveredHosts([]);
                            setDraft({ ...draft, context: event.target.value, controller: { namespace: '', name: '', type: 'other', httpPort: 80, httpsPort: 443 } });
                        }} />
                        <datalist id="ingress-profile-contexts">{contexts.map(context => <option key={context} value={context} />)}</datalist>
                    </label>
                    <button type="button" onClick={discover} disabled={discovering || !draft.context.trim()}
                        className="rounded border border-border px-3 py-1.5 text-sm text-text disabled:opacity-50">
                        {discovering ? 'Discovering…' : 'Discover controller and domains'}
                    </button>
                    <div className="grid grid-cols-2 gap-3">
                        <label className="block text-sm text-gray-300">Controller namespace
                            <input className={inputClass} value={controller.namespace} required onChange={event => updateController({ namespace: event.target.value })} />
                        </label>
                        <label className="block text-sm text-gray-300">Controller service
                            <input className={inputClass} value={controller.name} required onChange={event => updateController({ name: event.target.value })} />
                        </label>
                        <label className="block text-sm text-gray-300">HTTP service port
                            <input className={inputClass} type="number" min={0} max={65535} value={controller.httpPort} onChange={event => updateController({ httpPort: Number(event.target.value) })} />
                        </label>
                        <label className="block text-sm text-gray-300">HTTPS service port
                            <input className={inputClass} type="number" min={0} max={65535} value={controller.httpsPort} onChange={event => updateController({ httpsPort: Number(event.target.value) })} />
                        </label>
                    </div>
                    <p className="text-xs text-gray-400">Use the Service ports. Set an unused protocol to 0.</p>
                    <label className="block text-sm text-gray-300">Domain suffixes
                        <textarea className={`${inputClass} mt-1 font-mono`} rows={3} value={domainsText} required onChange={event => setDomainsText(event.target.value)}
                            placeholder={'dev.example.com\nstaging.example.com'} />
                    </label>
                    <p className="text-xs text-gray-400">One suffix per line. Each includes its apex and all subdomains: dev.example.com covers dev.example.com and *.dev.example.com. New ingresses under these suffixes work automatically.</p>
                    {suggestions.length > 0 && <div className="space-y-2">
                        <p className="text-xs text-gray-400">Suggested suffixes — select only the domains this cluster should own.</p>
                        <div className="flex flex-wrap gap-2">{suggestions.map(suffix => <button key={suffix} type="button"
                            className="rounded border border-border px-2 py-1 text-xs text-blue-400" onClick={() => setDomainsText(current => parseIngressDomains(`${current}\n${suffix}`).join('\n'))}>
                            Add {suffix}
                        </button>)}</div>
                    </div>}
                    {discoveredHosts.length > 0 && <details className="text-xs text-gray-400">
                        <summary>Discovered ingress hostnames ({discoveredHosts.length})</summary>
                        <ul className="mt-1 max-h-28 overflow-auto font-mono">{discoveredHosts.map(host => <li key={host}>{host}</li>)}</ul>
                    </details>}
                </fieldset>
                {error && <p role="alert" className="text-sm text-red-400 break-words">{error}</p>}
                <div className="flex justify-end gap-2">
                    <button type="button" disabled={saving} onClick={onClose} className="rounded px-3 py-2 text-sm text-gray-300">Cancel</button>
                    <button type="submit" disabled={!valid || saving || discovering} className="rounded bg-primary px-3 py-2 text-sm text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save forward'}</button>
                </div>
            </form>
        </div>
    </div>;
}

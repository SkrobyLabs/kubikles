import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DiscoverIngressForwardProfile } from 'wailsjs/go/app/App';
import type { IngressForwardProfile, IngressProfileController } from '~/hooks/useIngressForwardProfiles';

export function parseIngressDomains(value: string): string[] {
    return [...new Set(value.split(/[\s,;]+/).map(domain =>
        domain.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, ''),
    ).filter(Boolean))];
}

// The backend supplies non-overlapping suffixes with public suffix checks.
function rankDomains(domains: string[], hosts: string[]) {
    const counts = new Map(domains.map(domain => [domain, 0]));
    for (const host of hosts) {
        let suffix = host.replace(/^\*\./, '');
        while (suffix) {
            if (counts.has(suffix)) {
                counts.set(suffix, counts.get(suffix)! + 1);
                break;
            }
            const dot = suffix.indexOf('.');
            if (dot < 0) break;
            suffix = suffix.slice(dot + 1);
        }
    }
    return Array.from(counts, ([suffix, count]) => ({ suffix, count })).sort((a, b) => b.count - a.count);
}

const inputClass = 'w-full rounded border border-border bg-background px-3 py-2 text-sm text-text';
const textInputSettings = { autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, autoComplete: 'off' } as const;
const emptyController = (): IngressProfileController => ({ namespace: '', name: '', type: 'other', httpPort: 80, httpsPort: 443 });
const controllerFields = ['namespace', 'name', 'type', 'httpPort', 'httpsPort'] as const;

export default function IngressForwardProfileDialog({ profile, initialContext, contexts, onSave, onClose }: {
    profile?: IngressForwardProfile;
    initialContext: string;
    contexts: string[];
    onSave: (profile: IngressForwardProfile) => Promise<unknown>;
    onClose: () => void;
}) {
    const [draft, setDraft] = useState<IngressForwardProfile>(() => profile || {
        id: '', label: initialContext, context: initialContext,
        controller: emptyController(),
        domains: [], status: 'stopped', active: false, cleanupPending: false,
    });
    const [domainsText, setDomainsText] = useState(profile?.domains.join('\n') || '');
    const [suggestions, setSuggestions] = useState<ReturnType<typeof rankDomains>>([]);
    const [discoveredHosts, setDiscoveredHosts] = useState<string[]>([]);
    const [discovering, setDiscovering] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const requestRef = useRef(0);
    const savingRef = useRef(false);
    const mountedRef = useRef(true);
    const labelEditedRef = useRef(!!profile);
    const domainsEditedRef = useRef(!!profile);
    const controllerEditedRef = useRef(new Set<keyof IngressProfileController>(profile ? controllerFields : []));
    const dialogRef = useRef<HTMLDivElement>(null);
    const controller = draft.controller;
    const domains = parseIngressDomains(domainsText);
    const validPort = (port: number) => Number.isInteger(port) && port >= 0 && port <= 65535;
    const valid = !!draft.context.trim() && !!controller.namespace.trim() && !!controller.name.trim()
        && domains.length > 0 && validPort(controller.httpPort) && validPort(controller.httpsPort)
        && (controller.httpPort > 0 || controller.httpsPort > 0);

    useEffect(() => {
        mountedRef.current = true;
        const previousFocus = document.activeElement as HTMLElement | null;
        dialogRef.current?.focus();
        return () => { mountedRef.current = false; ++requestRef.current; previousFocus?.focus?.(); };
    }, []);

    const updateController = (changes: Partial<IngressProfileController>) => {
        for (const key of Object.keys(changes) as Array<keyof IngressProfileController>) controllerEditedRef.current.add(key);
        setDraft(current => ({ ...current, controller: { ...current.controller, ...changes } }));
    };
    const discover = useCallback(async (contextName: string) => {
        if (!contextName.trim() || !mountedRef.current || savingRef.current) return;
        const request = ++requestRef.current;
        setDiscovering(true); setError('');
        try {
            const result = await DiscoverIngressForwardProfile(contextName.trim()) as {
                warning?: string; controller?: IngressProfileController; hostnames: string[]; domains: string[];
            };
            if (!mountedRef.current || request !== requestRef.current) return;
            if (result.controller) setDraft(current => {
                if (request !== requestRef.current) return current;
                const discovered = result.controller!;
                return { ...current, controller: {
                    namespace: controllerEditedRef.current.has('namespace') ? current.controller.namespace : discovered.namespace,
                    name: controllerEditedRef.current.has('name') ? current.controller.name : discovered.name,
                    type: controllerEditedRef.current.has('type') ? current.controller.type : discovered.type,
                    httpPort: controllerEditedRef.current.has('httpPort') ? current.controller.httpPort : discovered.httpPort,
                    httpsPort: controllerEditedRef.current.has('httpsPort') ? current.controller.httpsPort : discovered.httpsPort,
                } };
            });
            const hosts = result.hostnames || [];
            const ranked = rankDomains(result.domains || [], hosts);
            const top = ranked[0];
            const defaults = top && top.count >= 2 && top.count > hosts.length / 2
                ? [top.suffix] : ranked.map(item => item.suffix);
            setDomainsText(current => request !== requestRef.current || domainsEditedRef.current
                ? current : defaults.join('\n'));
            setSuggestions(ranked);
            setDiscoveredHosts(hosts);
            if (result.warning) setError(result.warning);
            else if (!result.controller) setError('No controller detected. Enter the controller service manually.');
        } catch (err) {
            if (mountedRef.current && request === requestRef.current) setError(String(err));
        } finally {
            if (mountedRef.current && request === requestRef.current) setDiscovering(false);
        }
    }, []);
    const knownContext = !!draft.context.trim() && (draft.context.trim() === initialContext.trim() || contexts.includes(draft.context.trim()));
    const autoDiscover = !profile && knownContext;
    useEffect(() => {
        if (autoDiscover) void discover(draft.context);
        return () => { ++requestRef.current; };
    }, [autoDiscover, draft.context, discover]);

    const changeContext = (context: string) => {
        ++requestRef.current;
        setDiscovering(false); setSuggestions([]); setDiscoveredHosts([]); setError('');
        if (!domainsEditedRef.current) setDomainsText('');
        setDraft(current => {
            const reset = emptyController();
            return { ...current, context, label: labelEditedRef.current ? current.label : context, controller: {
                namespace: controllerEditedRef.current.has('namespace') ? current.controller.namespace : reset.namespace,
                name: controllerEditedRef.current.has('name') ? current.controller.name : reset.name,
                type: controllerEditedRef.current.has('type') ? current.controller.type : reset.type,
                httpPort: controllerEditedRef.current.has('httpPort') ? current.controller.httpPort : reset.httpPort,
                httpsPort: controllerEditedRef.current.has('httpsPort') ? current.controller.httpsPort : reset.httpsPort,
            } };
        });
    };
    const close = () => {
        if (savingRef.current) return;
        mountedRef.current = false;
        ++requestRef.current;
        onClose();
    };
    const save = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!valid || savingRef.current) return;
        ++requestRef.current;
        setDiscovering(false);
        savingRef.current = true; setSaving(true); setError('');
        try {
            await onSave({
                ...draft, label: draft.label.trim(), context: draft.context.trim(), domains,
                controller: { ...controller, namespace: controller.namespace.trim(), name: controller.name.trim() },
            });
            mountedRef.current = false;
            onClose();
        } catch (err) {
            if (mountedRef.current) setError(String(err));
        } finally { savingRef.current = false; if (mountedRef.current) setSaving(false); }
    };

    return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4">
        <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="ingress-profile-title"
            className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-lg border border-border bg-surface p-5 shadow-xl"
            onKeyDown={event => {
                if (event.key === 'Escape' && !saving) { event.stopPropagation(); close(); }
                if (event.key === 'Tab') {
                    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled)'));
                    const first = controls[0]; const last = controls[controls.length - 1];
                    if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) { event.preventDefault(); last?.focus(); }
                    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
                }
            }}>
            <h2 id="ingress-profile-title" className="text-lg font-semibold text-text">{profile ? 'Edit ingress forward' : 'Add ingress forward'}</h2>
            <p className="mt-1 text-sm text-gray-400">Save a cluster and its domain suffixes, then start forwarding from the list.</p>
            <form {...textInputSettings} onSubmit={save} className="mt-4 space-y-4">
                <fieldset disabled={saving} className="space-y-4">
                    <label className="block text-sm text-gray-300">Label
                        <input {...textInputSettings} className={inputClass} value={draft.label} onChange={event => {
                            labelEditedRef.current = true;
                            setDraft(current => ({ ...current, label: event.target.value }));
                        }} placeholder="Development cluster" />
                    </label>
                    <label className="block text-sm text-gray-300">Kubernetes context
                        <input {...textInputSettings} className={inputClass} list="ingress-profile-contexts" value={draft.context} required onChange={event => changeContext(event.target.value)} />
                        <datalist id="ingress-profile-contexts">{contexts.map(context => <option key={context} value={context} />)}</datalist>
                    </label>
                    <button type="button" onClick={() => discover(draft.context)} disabled={discovering || !draft.context.trim()}
                        className="rounded border border-border px-3 py-1.5 text-sm text-text disabled:opacity-50">
                        {discovering ? 'Discovering…' : 'Discover controller and domains'}
                    </button>
                    <div className="grid grid-cols-2 gap-3">
                        <label className="block text-sm text-gray-300">Controller namespace
                            <input {...textInputSettings} className={inputClass} value={controller.namespace} required onChange={event => updateController({ namespace: event.target.value })} />
                        </label>
                        <label className="block text-sm text-gray-300">Controller service
                            <input {...textInputSettings} className={inputClass} value={controller.name} required onChange={event => updateController({ name: event.target.value })} />
                        </label>
                        <label className="block text-sm text-gray-300">HTTP service port
                            <input {...textInputSettings} className={inputClass} type="number" min={0} max={65535} value={controller.httpPort} onChange={event => updateController({ httpPort: Number(event.target.value) })} />
                        </label>
                        <label className="block text-sm text-gray-300">HTTPS service port
                            <input {...textInputSettings} className={inputClass} type="number" min={0} max={65535} value={controller.httpsPort} onChange={event => updateController({ httpsPort: Number(event.target.value) })} />
                        </label>
                    </div>
                    <p className="text-xs text-gray-400">Use the Service ports. Set an unused protocol to 0.</p>
                    <label className="block text-sm text-gray-300">Domain suffixes
                        <textarea {...textInputSettings} className={`${inputClass} mt-1 font-mono`} rows={3} value={domainsText} required onChange={event => {
                            domainsEditedRef.current = true;
                            setDomainsText(event.target.value);
                        }}
                            placeholder={'dev.example.com\nstaging.example.com'} />
                    </label>
                    <p className="text-xs text-gray-400">Detected suffixes are editable, one per line. Each includes its apex and all subdomains. Save stores your choices; Start applies them. New ingresses under these suffixes work automatically.</p>
                    {suggestions.length > 0 && <div className="space-y-2">
                        <p className="text-xs text-gray-400">Suggested suffixes — select only the domains this cluster should own.</p>
                        <div className="flex flex-wrap gap-2">{suggestions.map(({ suffix, count }) => <button key={suffix} type="button"
                            aria-pressed={domains.includes(suffix)}
                            className="rounded border border-border px-2 py-1 text-xs text-blue-400" onClick={() => {
                                domainsEditedRef.current = true;
                                setDomainsText(current => {
                                    const selected = new Set(parseIngressDomains(current));
                                    if (selected.has(suffix)) selected.delete(suffix);
                                    else selected.add(suffix);
                                    return [...selected].join('\n');
                                });
                            }}>
                            {domains.includes(suffix) ? '✓ ' : '+ '}{suffix} · {count} {count === 1 ? 'host' : 'hosts'}
                        </button>)}</div>
                    </div>}
                    {discoveredHosts.length > 0 && <details className="text-xs text-gray-400">
                        <summary>Discovered ingress hostnames ({discoveredHosts.length})</summary>
                        <ul className="mt-1 max-h-28 overflow-auto font-mono">{discoveredHosts.map(host => <li key={host}>{host}</li>)}</ul>
                    </details>}
                </fieldset>
                {error && <p role="alert" className="text-sm text-red-400 break-words">{error}</p>}
                <div className="flex justify-end gap-2">
                    <button type="button" disabled={saving} onClick={close} className="rounded px-3 py-2 text-sm text-gray-300">Cancel</button>
                    <button type="submit" disabled={!valid || saving} className="rounded bg-primary px-3 py-2 text-sm text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save forward'}</button>
                </div>
            </form>
        </div>
    </div>;
}

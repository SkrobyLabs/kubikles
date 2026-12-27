import { RoutingImpact } from '~/components/shared/inspection/ForwardImpact';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DiscoverIngressForwardProfile } from 'wailsjs/go/app/App';
import type { IngressForwardProfile, IngressProfileController } from '~/hooks/useIngressForwardProfiles';
import { isWindowsPlatform } from '~/utils/platform';
import { coveringSuffix, domainConflict, domainProblem, parseIngressDomains, rankDomains } from './forwarding';

const inputClass = 'mt-1 w-full rounded border border-border bg-background px-3 py-1.5 text-sm text-text';
const textInputSettings = { autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, autoComplete: 'off' } as const;
const emptyController = (): IngressProfileController => ({ namespace: '', name: '', type: 'other', httpPort: 80, httpsPort: 443 });
const controllerFields = ['namespace', 'name', 'type', 'httpPort', 'httpsPort'] as const;

export default function IngressForwardProfileDialog({ profile, profiles = [], initialContext, contexts, onSave, onStart, onClose }: {
    profile?: IngressForwardProfile;
    profiles?: IngressForwardProfile[];
    initialContext: string;
    contexts: string[];
    onSave: (profile: IngressForwardProfile) => Promise<IngressForwardProfile>;
    onStart?: (id: string) => void;
    onClose: () => void;
}) {
    const [draft, setDraft] = useState<IngressForwardProfile>(() => profile || {
        id: '', label: initialContext, context: initialContext,
        controller: emptyController(),
        domains: [], status: 'stopped', active: false, cleanupPending: false,
    });
    const [domainsText, setDomainsText] = useState(profile?.domains.join('\n') || '');
    const [suggestions, setSuggestions] = useState<ReturnType<typeof rankDomains>>([]);
    const [controllers, setControllers] = useState<IngressProfileController[]>([]);
    const [discoveredHosts, setDiscoveredHosts] = useState<string[]>([]);
    const [discovering, setDiscovering] = useState(false);
    const [expandedController, setExpandedController] = useState(!!profile);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [saveError, setSaveError] = useState('');
    const requestRef = useRef(0);
    const savingRef = useRef(false);
    const mountedRef = useRef(true);
    const labelEditedRef = useRef(!!profile);
    const domainsEditedRef = useRef(!!profile);
    const chosenService = useRef<IngressProfileController | null>(null);
    const controllerEditedRef = useRef(new Set<keyof IngressProfileController>(profile ? controllerFields : []));
    const dialogRef = useRef<HTMLDialogElement>(null);
    const controller = draft.controller;
    const domains = parseIngressDomains(domainsText);
    const validPort = (port: number) => Number.isInteger(port) && port >= 0 && port <= 65535;
    const selected = new Set(domains);
    const included = new Set(discoveredHosts.filter(host => coveringSuffix(host, selected)));
    const domainError = domainProblem(domainsText);
    const portError = !validPort(controller.httpPort) || !validPort(controller.httpsPort)
        ? 'Enter whole service ports from 0 to 65535.'
        : !controller.httpPort && !controller.httpsPort ? 'Enable HTTP or HTTPS by entering a service port above 0.' : '';
    const missing = !draft.context.trim() ? 'Choose a Kubernetes context.'
        : !controller.namespace.trim() || !controller.name.trim() ? 'Enter the controller namespace and service.'
        : !domains.length ? 'Enter at least one domain suffix.' : '';
    const valid = !missing && !domainError && !portError;
    const conflict = valid ? domainConflict(draft.id, domains, profiles) : '';
    const matchedController = controllers.findIndex(candidate => controllerFields.every(key => candidate[key] === controller[key]));

    const canSummarize = matchedController >= 0 && !portError && !!controller.namespace.trim() && !!controller.name.trim();
    const showControllerFields = expandedController || !canSummarize;

    useEffect(() => {
        mountedRef.current = true;
        const previousFocus = document.activeElement as HTMLElement | null;
        const dialog = dialogRef.current;
        // CSS media queries see the unscaled window. The body reports the
        // space available after both Windows scaling and Kubikles zoom.
        const resize = dialog && new ResizeObserver(([{ contentRect: { width, height } }]) => {
            dialog.toggleAttribute('data-short', height <= 480);
            dialog.toggleAttribute('data-inline', width >= 640 && height < 420);
            dialog.toggleAttribute('data-narrow', width < 640);
        });
        resize?.observe(document.body);
        dialog?.showModal();
        dialog?.querySelector('input')?.focus();
        return () => {
            resize?.disconnect();
            mountedRef.current = false;
            ++requestRef.current;
            dialog?.close();
            previousFocus?.focus?.();
        };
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
                warning?: string; controller?: IngressProfileController; controllers?: IngressProfileController[]; hostnames: string[]; domains: string[];
            };
            if (!mountedRef.current || request !== requestRef.current) return;
            const candidates = result.controllers?.length ? result.controllers : result.controller ? [result.controller] : [];
            setControllers(candidates);
            if (candidates.length) setDraft(current => {
                if (request !== requestRef.current) return current;
                const chosen = chosenService.current;
                const discovered = chosen && candidates.find(item => item.namespace === chosen.namespace && item.name === chosen.name);
                const defaults = discovered || chosen || candidates[0];
                return { ...current, controller: {
                    namespace: controllerEditedRef.current.has('namespace') ? current.controller.namespace : defaults.namespace,
                    name: controllerEditedRef.current.has('name') ? current.controller.name : defaults.name,
                    type: controllerEditedRef.current.has('type') ? current.controller.type : defaults.type,
                    httpPort: controllerEditedRef.current.has('httpPort') ? current.controller.httpPort : defaults.httpPort,
                    httpsPort: controllerEditedRef.current.has('httpsPort') ? current.controller.httpsPort : defaults.httpsPort,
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
            else if (!candidates.length) setError('No controller detected. Enter the controller service manually.');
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
        chosenService.current = null;
        if (!controllerEditedRef.current.size) setExpandedController(false);
        setDiscovering(false); setSuggestions([]); setDiscoveredHosts([]); setControllers([]); setError('');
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
    const save = async (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!valid || savingRef.current) return;
        const startAfterSave = (event.nativeEvent as SubmitEvent | undefined)?.submitter?.getAttribute('value') === 'start';
        if (startAfterSave && (!onStart || conflict)) return;
        ++requestRef.current;
        setDiscovering(false);
        savingRef.current = true; setSaving(true); setSaveError('');
        try {
            const saved = await onSave({
                ...draft, label: draft.label.trim(), context: draft.context.trim(), domains,
                controller: { ...controller, namespace: controller.namespace.trim(), name: controller.name.trim() },
            });
            mountedRef.current = false;
            onClose();
            // Startup can take time or require authorization. Show it in the
            // list immediately so it can be cancelled, retried or cleaned up.
            if (startAfterSave) onStart?.(saved.id);
        } catch (err) {
            if (mountedRef.current) setSaveError(String(err));
        } finally { savingRef.current = false; if (mountedRef.current) setSaving(false); }
    };

    const chooseController = (candidate: IngressProfileController) => {
        // The user explicitly chose a complete discovered service. Any new
        // edits after this point are protected from later refreshes again.
        controllerEditedRef.current.clear();
        chosenService.current = candidate;
        setExpandedController(false);
        setSaveError('');
        setDraft(current => ({ ...current, controller: candidate }));
    };
    const toggleDomain = (suffix: string) => {
        domainsEditedRef.current = true;
        setSaveError('');
        setDomainsText(current => {
            const chosen = new Set(parseIngressDomains(current));
            if (chosen.has(suffix)) chosen.delete(suffix);
            else chosen.add(suffix);
            return [...chosen].join('\n');
        });
    };
    const portInput = (key: 'httpPort' | 'httpsPort') => <input {...textInputSettings} className={inputClass}
        type="number" min={0} max={65535} required aria-invalid={!!portError}
        value={Number.isNaN(controller[key]) ? '' : controller[key]}
        onChange={event => updateController({ [key]: event.target.value === '' ? Number.NaN : Number(event.target.value) })} />;
    const scope = domains.length === 1 ? domains[0] : `${domains.length} domains`;
    const startHint = <><span className="text-gray-200">Start routes {scope} and {domains.length === 1 ? 'its' : 'their'} subdomains.</span>{' '}
        {isWindowsPlatform() ? 'Windows may ask for administrator approval.' : 'Administrator approval may be required.'}</>;

    return <dialog ref={dialogRef} aria-labelledby="ingress-profile-title" onCancel={event => { event.preventDefault(); close(); }}
        className="ingress-editor max-h-[calc(100%-1.75rem)] w-[47rem] max-w-[calc(100%-1.5rem)] flex-col open:flex overflow-hidden rounded-xl border border-border bg-surface p-0 text-gray-200 shadow-xl backdrop:bg-black/60 [overflow-wrap:anywhere] [&_:focus-visible]:outline [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-primary">
        <form {...textInputSettings} onSubmit={save} onChange={() => setSaveError('')}
            onKeyDown={event => {
                if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                    event.preventDefault();
                    event.stopPropagation();
                    if (valid && !saving) event.currentTarget.requestSubmit();
                }
            }}
            className="flex min-h-0 flex-col text-sm">
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3">
                <h2 id="ingress-profile-title" className="text-lg font-semibold">{profile ? 'Edit ingress forward' : 'Add ingress forward'}</h2>
                <button type="button" onClick={() => discover(draft.context)} disabled={saving || discovering || !draft.context.trim()}
                    className="rounded border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-surface-hover disabled:opacity-50">
                    {discovering ? 'Discovering…' : 'Discover controller and domains'}
                </button>
            </header>
            <div className="min-h-0 overflow-y-auto overscroll-contain px-5 py-4">
                <fieldset disabled={saving} className="min-w-0">
                    <div className="ingress-identity grid gap-3">
                        <label className="text-gray-200">Kubernetes context
                            <input {...textInputSettings} className={inputClass} list="ingress-profile-contexts" value={draft.context} required onChange={event => changeContext(event.target.value)} />
                            <datalist id="ingress-profile-contexts">{contexts.map(context => <option key={context} value={context} />)}</datalist>
                        </label>
                        <label className="text-gray-200">Label
                            <input {...textInputSettings} className={inputClass} value={draft.label} onChange={event => {
                                labelEditedRef.current = true;
                                setDraft(current => ({ ...current, label: event.target.value }));
                            }} placeholder={draft.context || 'Development cluster'} />
                        </label>
                    </div>
                    {error && <p role="alert" className="border-l-2 border-warning pl-3 text-sm">{error}</p>}
                    <section className={`${showControllerFields ? '' : 'ingress-controller-summary'} border-t border-border pt-3`} aria-labelledby="ingress-controller-title">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <h3 id="ingress-controller-title" className="text-sm font-semibold text-gray-100">Ingress controller</h3>
                            <span className="text-xs text-gray-400" role="status">
                                {discovering ? 'Looking up services and hosts…'
                                    : controllers.length > 1 ? controllers.length + ' detected'
                                    : matchedController >= 0 ? 'Detected' : 'Enter service details'}
                            </span>
                            {canSummarize && <button type="button" aria-expanded={showControllerFields} aria-controls="ingress-controller-fields"
                                className="ml-auto rounded px-1 py-0.5 text-xs underline underline-offset-2 hover:bg-surface-hover"
                                onClick={() => setExpandedController(current => !current)}>
                                {showControllerFields ? 'Hide service details' : 'Edit service and ports'}
                            </button>}
                        </div>
                        {controllers.length === 1 && !showControllerFields && <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded border border-border bg-background px-3 py-1.5">
                            <span>{controller.namespace}/{controller.name}</span>
                            <span className="text-xs text-gray-300">HTTP {controller.httpPort || 'off'} · HTTPS {controller.httpsPort || 'off'}</span>
                        </div>}
                        {controllers.length > 1 && <select aria-label="Discovered controllers" className="w-full truncate py-1.5 pl-3 pr-9 text-sm"
                            value={matchedController} onChange={event => chooseController(controllers[Number(event.target.value)])}>
                            {matchedController < 0 && <option value={-1} disabled>Choose a detected service to replace the fields below</option>}
                            {controllers.map((item, index) => <option key={`${item.namespace}/${item.name}`} value={index}>
                                {item.namespace}/{item.name} · HTTP {item.httpPort || 'off'} · HTTPS {item.httpsPort || 'off'}
                            </option>)}
                        </select>}
                        {controllers.length === 1 && matchedController === -1 && <button type="button" className="rounded border border-border px-2 py-1 text-left text-xs hover:bg-surface-hover"
                            onClick={() => chooseController(controllers[0])}>Use detected service {controllers[0].namespace}/{controllers[0].name} and its ports</button>}
                        <div id="ingress-controller-fields" hidden={!showControllerFields} className="space-y-2"
                            onFocus={() => setExpandedController(true)}>
                            <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                                <label className="col-span-2 text-gray-200 sm:col-span-1">Controller namespace
                                    <input {...textInputSettings} className={inputClass} value={controller.namespace} required onChange={event => updateController({ namespace: event.target.value })} />
                                </label>
                                <label className="col-span-2 text-gray-200 sm:col-span-1">Controller service
                                    <input {...textInputSettings} className={inputClass} value={controller.name} required onChange={event => updateController({ name: event.target.value })} />
                                </label>
                                <label className="text-gray-200">HTTP service port{portInput('httpPort')}</label>
                                <label className="text-gray-200">HTTPS service port{portInput('httpsPort')}</label>
                            </div>
                            <p className="text-xs text-gray-400">Use the ports exposed by the Service. Set an unused protocol to 0.</p>
                        </div>
                    </section>
                    <section className="border-t border-border pt-3">
                        <label className="ingress-domain-field block text-sm font-semibold text-gray-100">Domain suffixes
                            <textarea {...textInputSettings} className={`${inputClass} block resize-y font-mono font-normal`} rows={2}
                                aria-describedby="ingress-domain-hint" aria-invalid={!!domainError} value={domainsText} required onChange={event => {
                                    domainsEditedRef.current = true;
                                    setDomainsText(event.target.value);
                                }} placeholder={'dev.example.com\nstaging.example.com'} />
                        </label>
                        <p id="ingress-domain-hint" className="text-xs text-gray-400">One per line. Each routes the domain and all subdomains, including future hosts.</p>
                        {suggestions.length > 0 && <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto py-0.5" role="group" aria-label="Suggested domain suffixes">
                            {suggestions.map(({ suffix, count }) => <button key={suffix} type="button" aria-pressed={selected.has(suffix)}
                                className={`rounded border px-2 py-1 text-left text-xs hover:bg-surface-hover ${selected.has(suffix) ? 'border-primary bg-surface-light text-gray-100' : 'border-border text-gray-300'}`}
                                onClick={() => toggleDomain(suffix)}>
                                {selected.has(suffix) ? '✓ ' : '+ '}{suffix} · {count} {count === 1 ? 'host' : 'hosts'}
                            </button>)}
                        </div>}
                        {discoveredHosts.length > 0 && <details className="text-xs text-gray-300">
                            <summary className="cursor-pointer font-medium">{included.size} of {discoveredHosts.length} discovered hosts covered</summary>
                            <ul className="mt-1 max-h-36 overflow-auto">
                                {discoveredHosts.map(host => <li key={host} className="flex items-center justify-between gap-2 py-0.5">
                                    <code>{host}</code><span className="shrink-0">{included.has(host) ? 'Included' : 'Not covered'}</span>
                                </li>)}
                            </ul>
                        </details>}
                    </section>
                </fieldset>
                {valid && <RoutingImpact draft profile={{ ...draft, domains }} profiles={profiles}
                    matches={discoveredHosts.length ? included.size : undefined} />}
            </div>
            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-3 py-3 sm:px-5">
                {saveError || portError || domainError || conflict ?
                    <p role="alert" className="max-h-20 w-full overflow-auto border-l-2 border-warning pl-2 text-sm">{saveError || portError || domainError || conflict}</p> :
                    <p className="max-h-16 min-w-0 flex-[1_1_12rem] overflow-auto text-xs leading-relaxed text-gray-400" aria-live="polite">
                        {discovering && missing ? 'You can also enter the details manually.' : missing || (onStart ? startHint : 'Saving keeps this forward stopped.')}
                    </p>}
                <div className="ml-auto flex flex-wrap justify-end gap-2 text-sm">
                    <button type="button" disabled={saving} onClick={close} className="rounded px-3 py-2 hover:bg-surface-hover">Cancel</button>
                    <button type="submit" disabled={!valid || saving} className={`rounded border px-3 py-2 font-medium disabled:opacity-50 ${onStart && !conflict ? 'border-border hover:bg-surface-hover' : 'border-transparent ingress-primary'}`}>
                        {saving ? 'Saving…' : 'Save forward'}
                    </button>
                    {onStart && !conflict && <button type="submit" value="start" disabled={!valid || saving} className="rounded border border-transparent ingress-primary px-3 py-2 font-medium disabled:opacity-50">Save and start</button>}
                </div>
            </footer>
        </form>
    </dialog>;
}

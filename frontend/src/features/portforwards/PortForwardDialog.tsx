import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
    AddPortForwardConfig, UpdatePortForwardConfig, StartPortForward, GetActivePortForwards,
    CheckPortForwardBinding, GetForwardTargetPorts,
} from 'wailsjs/go/app/App';
import { BrowserOpenURL } from 'wailsjs/runtime/runtime';
import { forwardURL, hasListener } from '~/utils/forwardAddress';
import { portForwardConfigSchema } from '~/lib/validation';
import type { PortForwardConfigFormValues } from '~/lib/validation/schemas/portForward';
import './forwarding.css';

interface Props {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    currentContext: string;
    contexts?: string[];
    config?: any;
    target?: { namespace: string; resourceType: 'pod' | 'service'; resourceName: string; remotePort: number; label: string };
    onChanged?: () => void;
    failure?: string;
}

export default function PortForwardDialog(props: Props) {
    if (!props.open) return null;
    return createPortal(<ForwardForm {...props} />, document.body);
}

type Draft = PortForwardConfigFormValues;
const integerPort = (value: number) => Number.isInteger(value) && value > 0 && value <= 65535;
const message = (err: unknown) => err instanceof Error ? err.message : String(err);

function ForwardForm({ onOpenChange, currentContext, contexts = [], config, target, onChanged, failure }: Props) {
    const dialog = useRef<HTMLDialogElement>(null);
    const alive = useRef(false);
    const [draft, setDraft] = useState<Draft>(() => ({
        id: '', context: currentContext, resourceType: 'pod', resourceName: '', namespace: '', remotePort: 0, localPort: 0,
        label: '', favorite: false, autoStart: false, keepAlive: false, https: false, ...target, ...config,
        localAddress: config ? config.localAddress || 'localhost' : '127.0.0.1', startNow: !config, openInBrowser: false,
    }));
    const [availablePorts, ports] = useState<number[]>([]);
    const [portNotice, notice] = useState('');
    const [binding, setBinding] = useState<{ key: string; suggested?: number; error?: string }>();
    const [review, setReview] = useState(false);
    const [pending, setPending] = useState('');
    const [error, setError] = useState(failure || '');
    const [running, setRunning] = useState(false);
    const [attempt, retry] = useState(0);
    const [random, randomize] = useState(0);
    const [pickPort, setPickPort] = useState(!config?.localPort);
    const fixed = !!draft.id || !!target;
    const { id, context, resourceName, resourceType, remotePort, namespace, localPort, localAddress } = draft;
    const bindingKey = JSON.stringify([id, localPort, localAddress, attempt, random, pickPort]);
    const checked = binding?.key === bindingKey ? binding : undefined;
    const collision = !!checked?.suggested && checked.suggested !== localPort && !pickPort;
    const valid = !!context && !!namespace.trim() && !!resourceName.trim() && integerPort(remotePort) && integerPort(localPort);
    const canStart = valid && !running && !!checked && !checked.error && !collision && !pickPort;
    const endpoint = `${context || 'Context'} / ${namespace || 'Namespace'} / ${resourceType}/${resourceName || '…'}:${remotePort || '…'}`;
    const patch = (v: Partial<Draft>) => {
        setReview(false);
        setError('');
        setDraft(prev => ({ ...prev, ...v }));
    };
    const changeTarget = (values: Partial<Draft>) => {
        ports([]);
        patch({ ...values, remotePort: 0 });
    };
    useEffect(() => {
        const el = dialog.current!;
        alive.current = true;
        el.showModal();
        return () => { alive.current = false; el.close(); };
    }, []);
    useEffect(() => {
        if (!id) return;
        let active = true;
        void GetActivePortForwards().then((rows: any[]) => {
            if (active) setRunning(!!rows?.some(r => r.config?.id === id && hasListener(r.status)));
        }).catch(() => { /* updates to a running binding are also blocked by the manager */ });
        return () => { active = false; };
    }, [id, attempt]);
    useEffect(() => {
        if (fixed || !context || !namespace || !resourceName) { notice(''); return; }
        let active = true;
        notice('Checking declared ports…');
        const timer = window.setTimeout(async () => {
            try {
                const result = await GetForwardTargetPorts(context, namespace, resourceType, resourceName) || [];
                if (!active) return;
                ports(result);
                notice(result.length ? '' : 'No declared ports. Enter a port directly.');
                if (result.length) setDraft(prev => prev.remotePort ? prev : { ...prev, remotePort: result[0] });
            } catch {
                if (active) notice('Port discovery unavailable. Enter a known port.');
            }
        }, 300);
        return () => { active = false; clearTimeout(timer); };
    }, [fixed, context, namespace, resourceType, resourceName]);

    useEffect(() => {
        if (!pickPort && !integerPort(localPort)) return;
        let active = true;
        const timer = window.setTimeout(async () => {
            try {
                const suggested = await CheckPortForwardBinding(id, localAddress, pickPort ? 0 : localPort);
                if (!active) return;
                if (!integerPort(suggested)) throw Error('No free loopback port found.');
                if (pickPort) {
                    setDraft(d => ({ ...d, localPort: suggested }));
                    setPickPort(false);
                } else setBinding({ key: bindingKey, suggested });
            } catch (err) {
                if (active) setBinding({ key: bindingKey, error: message(err) });
            }
        }, pickPort ? 0 : 170);
        return () => { active = false; clearTimeout(timer); };
    }, [id, localAddress, localPort, bindingKey, pickPort]);

    async function save(start: boolean) {
        if (!valid || pending || (start && !canStart)) return;
        const parsed = portForwardConfigSchema.safeParse({ ...draft, startNow: start });
        if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
        if (start && !review) { setReview(true); return; }
        setPending('Saving…');
        setError('');
        let saved = false;
        let launched = false;
        try {
            const { openInBrowser, startNow, ...body } = parsed.data;
            if (start && await CheckPortForwardBinding(id, localAddress, localPort) !== localPort)
                throw Error('The requested port is busy. Use the new suggestion or save stopped.');
            if (!alive.current) return;
            let savedID = id;
            if (savedID) await UpdatePortForwardConfig({ ...config, ...body });
            else {
                const created = await AddPortForwardConfig({ ...body, createdAt: undefined });
                if (!created?.id) throw Error('The saved forward did not return an ID.');
                savedID = created.id;
                if (alive.current) setDraft(d => ({ ...d, id: savedID }));
            }
            saved = true;
            onChanged?.();
            if (startNow) {
                setPending('Starting…');
                await StartPortForward(savedID);
                launched = true;
                if (openInBrowser) {
                    setPending('Waiting for listener…');
                    for (let i = 0; i < 40; i++) {
                        const forward = (await GetActivePortForwards() || []).find((r: any) => r.config?.id === savedID);
                        if (!alive.current) return;
                        if (forward?.status === 'running') { BrowserOpenURL(forwardURL(body)); break; }
                        if (forward?.status === 'error') throw Error(forward.error || 'Listener failed.');
                        if (i === 39) throw Error('No ready listener reported within 10 seconds.');
                        await new Promise(done => window.setTimeout(done, 250));
                    }
                }
            }
            onChanged?.();
            if (alive.current) onOpenChange(false);
        } catch (err) {
            if (!alive.current) return;
            setError((saved ? launched ? 'Saved. Browser not opened. ' : 'Saved, but the listener failed to start. ' : '') + message(err));
            setReview(false);
            retry(n => n + 1);
        } finally {
            if (alive.current) setPending('');
        }
    }

    const flags = [
        ['favorite', 'Favorite'], ['autoStart', 'Start on context switch'], ['keepAlive', 'Keep alive across contexts'],
        ['openInBrowser', 'Open browser when ready'],
    ] as const;
    return <dialog className="forward-dialog" ref={dialog} aria-labelledby="forward-heading"
        onCancel={e => { e.preventDefault(); if (!pending) onOpenChange(false); }}
        onClick={e => { if (e.target === e.currentTarget && !pending) onOpenChange(false); }}>
        <form className="flex flex-col min-h-0 h-full" onSubmit={e => { e.preventDefault(); void save(true); }}>
            <header className="forward-title">
                <h2 id="forward-heading">{review ? 'Review port forward' : id ? 'Edit port forward' : 'New port forward'}</h2>
                <button type="button" className="workspace-control" disabled={!!pending} aria-label="Close dialog" onClick={() => onOpenChange(false)}>×</button>
            </header>
            <div className="forward-body">
                <fieldset disabled={!!pending} hidden={review}>
                    <h3>Remote target</h3>
                    {fixed ? <p className="forward-route">{endpoint}</p> : <div className="forward-fields">
                        <label>Context<select value={context} onChange={e => changeTarget({ context: e.target.value })}>
                            {[...new Set([currentContext, ...contexts])].map(ctx => <option key={ctx} value={ctx}>{ctx || 'Choose context'}</option>)}
                        </select></label>
                        <label>Namespace<input value={namespace} autoComplete="off" placeholder="default"
                            onChange={e => changeTarget({ namespace: e.target.value.trim() })} /></label>
                        <label>Kind<select value={resourceType} onChange={e => changeTarget({ resourceType: e.target.value as Draft['resourceType'] })}>
                            <option value="pod">Pod</option><option value="service">Service</option>
                        </select></label>
                        <label>Resource name<input value={resourceName} autoComplete="off" spellCheck={false}
                            onChange={e => changeTarget({ resourceName: e.target.value.trim() })} /></label>
                        <label>Remote port<input type="number" min={1} max={65535} value={remotePort || ''} list="forward-declared-ports"
                            onChange={e => patch({ remotePort: Number(e.target.value) })} /></label>
                        <datalist id="forward-declared-ports">{availablePorts.map(n => <option key={n} value={n} />)}</datalist>
                        <div className="inspection-message">{portNotice || availablePorts.join(', ')}</div>
                    </div>}
                    <h3>Local listener</h3>
                    <div className="forward-fields">
                        <label>Loopback address<select value={localAddress} disabled={running}
                            onChange={e => patch({ localAddress: e.target.value as Draft['localAddress'] })}>
                            <option>127.0.0.1</option><option>::1</option><option>localhost</option>
                        </select></label>
                        <label>Local port<input type="number" min={1} max={65535} value={localPort || ''} disabled={running}
                            onChange={e => { setPickPort(false); patch({ localPort: Number(e.target.value) }); }} /></label>
                        <button type="button" className="workspace-control" disabled={running}
                            onClick={() => { randomize(n => n + 1); setPickPort(true); setError(''); }}>Suggest free port</button>
                        <label>Browser scheme<select value={draft.https ? 'https' : 'http'} onChange={e => patch({ https: e.target.value === 'https' })}>
                            <option>http</option><option>https</option>
                        </select></label>
                    </div>
                    {running && <p className="inspection-message">Stop this forward before changing its listener.</p>}
                    <label className="block mt-3">Label<input value={draft.label} autoComplete="off" onChange={e => patch({ label: e.target.value })} /></label>
                    <div className="forward-flags">
                        {flags.map(([key, label]) => <label key={key}><input type="checkbox" checked={draft[key]}
                            disabled={key === 'openInBrowser' && running} onChange={e => patch({ [key]: e.target.checked })} /> {label}</label>)}
                    </div>
                </fieldset>
                <div className="forward-route"><strong>{forwardURL(draft)}</strong> → {endpoint}</div>
                <p className="inspection-message">Loopback only · reachable from this device. The browser scheme changes the URL.</p>
                {review && <p>{flags.filter(([k]) => draft[k]).map(([, l]) => l).join(' · ')}</p>}
                {(!integerPort(localPort) && !pickPort || remotePort !== 0 && !integerPort(remotePort)) &&
                    <p className="inspection-message warning">Enter whole ports from 1 to 65535.</p>}
                {collision && <p role="status" className="inspection-message warning">Port {localPort} is busy or reserved.
                    <button type="button" className="inspection-link ml-2" onClick={() => patch({ localPort: checked!.suggested })}>Use {checked?.suggested}</button>
                </p>}
                {checked?.error && <p role="status" className="inspection-message warning">{checked.error}
                    <button type="button" className="inspection-link ml-2" onClick={() => retry(n => n + 1)}>Retry check</button></p>}
                {error && <p className="inspection-message warning" role="alert">{error}</p>}
            </div>
            <footer className="forward-actions">
                <button type="button" className="workspace-control" disabled={!!pending}
                    onClick={() => review ? setReview(false) : onOpenChange(false)}>{review ? 'Back' : 'Cancel'}</button>
                {!review && <button type="button" className="workspace-control ml-auto" disabled={!valid || !!pending} onClick={() => save(false)}>
                    {running ? 'Save changes' : 'Save stopped'}</button>}
                {!running && <button type="submit" className="workspace-control forward-primary ml-auto" disabled={!canStart || !!pending}>
                    {pending || (review ? 'Start forward' : 'Review and start')}</button>}
            </footer>
        </form>
    </dialog>;
}

import { useEffect, useRef, useState } from 'react';
import { GlobeAltIcon } from '@heroicons/react/24/outline';
import { StartEmbeddedBrowser, StopEmbeddedBrowser, GetEmbeddedBrowserStatus, SendTextToEmbeddedBrowser } from 'wailsjs/go/app/App';
import type { app } from 'wailsjs/go/models';
import { usePluginPermission } from '~/plugins/PluginHost';
import { useK8s, useUI } from '~/context';
import { ObjectLink } from '~/components/shared/inspection/ObjectLink';
import { requestOpenLocal } from '~/lib/links/bus';

export default function EmbeddedBrowser() {
    const { namespaces, currentNamespace, currentContext } = useK8s();
    const { setActiveView } = useUI();
    const choices = namespaces.filter(ns => ns && ns !== '*');
    const [selection, setSelection] = useState(currentNamespace);
    const namespace = choices.includes(selection) ? selection : choices[0] || 'default';
    const [session, setSession] = useState<app.EmbeddedBrowserSession | null>(null);
    const [operation, setOperation] = useState<'restore' | 'start' | 'stop' | null>('restore');
    const [error, setError] = useState('');
    const [stopped, setStopped] = useState('');
    const [iframeKey, setIframeKey] = useState(0);
    const viewer = useRef<HTMLIFrameElement>(null);
    const [clipboardOpen, setClipboardOpen] = useState(false);
    const [text, setText] = useState('');
    const [transfer, setTransfer] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
    const generation = useRef(0);
    const canSend = usePluginPermission('embedded-browser', 'browser.sendText');
    const owner = session?.context || currentContext;
    const stale = owner !== currentContext;
    const running = session?.status === 'running';
    const cleanup = session?.status === 'error' && session.podName;
    const listener = session?.listener || (running ? 'running' : 'stopped');
    const ready = running && !!session?.localPort && listener === 'running';
    const url = ready ? `http://localhost:${session.localPort}` : null;
    const busy = !!operation;
    const showText = canSend && ready && !stale && clipboardOpen && !busy;

    function receive(status: app.EmbeddedBrowserSession) {
        setSession(!status || status.status === 'stopped' ? null : status);
        setError(status?.error || '');
    }

    async function refresh() {
        const id = ++generation.current;
        try {
            const status = await GetEmbeddedBrowserStatus();
            if (id === generation.current) receive(status);
        } catch (err) {
            if (id === generation.current) setError(String(err));
        } finally {
            if (id === generation.current) setOperation(null);
        }
    }

    useEffect(() => {
        void refresh();
        return () => { generation.current++; };
    }, []);
    useEffect(() => {
        if (!running || busy) return;
        const timer = setTimeout(() => void refresh(), ready ? 5000 : 1600);
        return () => clearTimeout(timer);
    }, [session, ready, busy, running, error]);

    // The initial listener can open before KasmVNC is ready. Allow a
    // single retry, but never replace a viewer someone has started using.
    useEffect(() => {
        const frame = viewer.current;
        if (!url || !frame || stale) return;
        const timer = setTimeout(() => {
            if (frame === viewer.current && document.activeElement !== frame) setIframeKey(k => k + 1);
        }, 2000);
        const cancel = () => clearTimeout(timer);
        frame.addEventListener('pointerenter', cancel);
        frame.addEventListener('focus', cancel);
        window.addEventListener('blur', cancel);
        return () => {
            cancel();
            frame.removeEventListener('pointerenter', cancel);
            frame.removeEventListener('focus', cancel);
            window.removeEventListener('blur', cancel);
        };
    }, [url, stale]);

    useEffect(() => {
        if (showText) return;
        setClipboardOpen(false);
        setTransfer('idle');
        setText('');
    }, [showText]);
    useEffect(() => {
        if (transfer !== 'sent') return;
        const timer = setTimeout(() => setClipboardOpen(false), 1250);
        return () => clearTimeout(timer);
    }, [transfer]);

    async function perform(start: boolean) {
        const id = ++generation.current;
        setOperation(start ? 'start' : 'stop');
        setStopped('');
        setError('');
        try {
            if (start) {
                const status = await StartEmbeddedBrowser(namespace);
                if (id === generation.current) receive(status);
            } else {
                await StopEmbeddedBrowser();
                if (id !== generation.current) return;
                setStopped(`Listener stopped · Pod removal accepted for ${owner} / ${session?.namespace} / ${session?.podName}`);
                setSession(null);
            }
        } catch (err) {
            // A failed start can also leave a temporary pod needing cleanup.
            try {
                const state = await GetEmbeddedBrowserStatus();
                if (id === generation.current) receive(state);
            } catch { /* Preserve the last known session and retry control. */ }
            if (id === generation.current) setError(err instanceof Error ? err.message : String(err));
        } finally {
            if (id === generation.current) setOperation(null);
        }
    }

    async function send() {
        if (!showText || !text || transfer === 'sending') return;
        setTransfer('sending');
        try {
            await SendTextToEmbeddedBrowser(text);
            setTransfer('sent');
            setText('');
        } catch {
            setTransfer('failed');
        }
    }

    function forwards() {
        if (stale) requestOpenLocal({ target: 'view', cluster: { context: owner }, view: 'portforwards' });
        else setActiveView('portforwards');
    }

    return <section className="h-full flex flex-col bg-background text-text overflow-auto">
        <header className="workspace-page-head">
            <h1 className="flex items-center gap-2"><GlobeAltIcon className="h-5 w-5 text-primary"/>Embedded Browser</h1>
            {ready && !stale && <>
                {canSend && <button aria-pressed={clipboardOpen} onClick={() => setClipboardOpen(value => !value)}>Clipboard</button>}
                <button disabled={busy} onClick={() => setIframeKey(k => k + 1)}>Reload</button>
            </>}
            {(running || cleanup) && <button className="workspace-control inspection-danger" onClick={() => perform(false)} disabled={busy}>
                {operation === 'stop' ? 'Stopping…' : cleanup ? 'Retry Stop' : 'Stop Browser'}
            </button>}
        </header>
        <div className="inspection-line shrink-0 border-b border-border px-4 py-2 text-xs bg-surface">
            <b>{owner}</b>
            {session?.podName ? <>
                <span>/ {session.namespace} /</span>
                {stale ? <b>{session.podName}</b> :
                    <ObjectLink kind="Pod" namespace={session.namespace} name={session.podName} uid={session.podUID}/>}
                <span>→</span>
                <button className="inspection-link" title={session.forwardID || 'Port Forwards'} onClick={forwards}>
                    {session.localPort ? 'localhost:' + session.localPort + ' · ' : 'Listener · '}{listener}
                </button>
                <button className="inspection-link" disabled={busy} onClick={() => void refresh()}>Check status</button>
            </> : <label>Namespace <select className="workspace-control ml-1" value={namespace} disabled={busy} onChange={e => setSelection(e.target.value)}>
                {(choices.length ? choices : ['default']).map(ns => <option key={ns}>{ns}</option>)}
            </select></label>}
        </div>
        {stale && <p className="inspection-message warning">The browser remains on {owner}. Return there to send text. Stop will clean up its original session.</p>}
        {stopped && <p className="inspection-message" role="status">{stopped}</p>}
        {error && <p className="inspection-message warning" role="alert">{error}</p>}
        {running && !ready && <div className="inspection-message warning" role="status">
            Local listener {listener} {session.listenerError && ' · ' + session.listenerError}{' '}
            <button className="inspection-link" onClick={forwards}>Open Port Forwards</button>
        </div>}
        {showText && <div className="p-3 border-b border-border">
            <p className="text-xs mb-2">Send text to Chromium on {owner}. Paste with Ctrl+V in the remote browser.</p>
            <div className="inspection-line">
                <textarea aria-label="Text for the browser pod" autoFocus className="data-field flex-1 font-mono text-xs" rows={3} placeholder="Paste here…"
                    value={text} onChange={event => { setText(event.target.value); setTransfer('idle'); }}/>
                <button className="workspace-control primary" disabled={!text || transfer === 'sending'} onClick={send}>
                    {transfer === 'sending' ? 'Sending…' : transfer === 'sent' ? 'Sent' : 'Send to Browser'}
                </button>
                <button className="workspace-control" onClick={() => setClipboardOpen(false)}>Cancel</button>
            </div>
            {transfer === 'failed' && <p role="alert">Could not send text. Check the browser pod and retry.</p>}
        </div>}
        {url && !stale ? <iframe ref={viewer} key={iframeKey} src={url} title="Embedded Browser" className="w-full flex-1 min-h-44 border-0"
            allow={canSend ? 'clipboard-read; clipboard-write' : undefined} /> :
            <div className="flex-1 flex items-center justify-center p-5">
                <section className="inspection-card w-full max-w-lg">
                    {cleanup ? <p>Retry Stop to remove the browser pod. A new session can start after cleanup.</p> :
                    running ? <p>Session retained on {owner}. {stale ? 'Switch back to resume browsing.' : 'Waiting for the local listener.'}</p> :
                    operation === 'restore' ? <p>Checking for an existing session…</p> :
                    operation === 'start' || session?.status === 'starting' ?
                        <p role="status">Launching Chromium in {namespace}… The initial image pull can take several minutes.</p> :
                        <>
                            <h3>Open a browser inside the cluster</h3>
                            <p className="text-sm">Kubikles creates a temporary Chromium pod in {namespace} and forwards its display to a local port. The pod can reach internal services allowed by its network policies.</p>
                            <p className="text-xs">Leaving this page keeps the session running. Stop Browser closes the forward and requests pod deletion.</p>
                            <div className="inspection-line">
                                <button className="workspace-control primary" disabled={busy || !currentContext} onClick={() => perform(true)}>Start Browser</button>
                                <button className="inspection-link" onClick={() => setActiveView('services')}>Services</button>
                                <button className="inspection-link" onClick={forwards}>Port Forwards</button>
                            </div>
                        </>}
                </section>
            </div>}
    </section>;
}

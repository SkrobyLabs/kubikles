import React, { useEffect, useRef, useState } from 'react';
import { AddHelmRepository, PreviewHelmIndex } from 'wailsjs/go/app/App';
import { useNotification } from '~/context';
import { helmRepoSchema } from '~/lib/validation';
import { OCIRegistryLoginDialog } from '../oci';
import './sources.css';

const popular = {
    bitnami: 'https://charts.bitnami.com/bitnami',
    'prometheus-community': 'https://prometheus-community.github.io/helm-charts',
    grafana: 'https://grafana.github.io/helm-charts',
    jetstack: 'https://charts.jetstack.io',
    'ingress-nginx': 'https://kubernetes.github.io/ingress-nginx',
};

function parse(address: string, registry: boolean) {
    const raw = address.trim();
    try {
        if (!raw || (!registry && !/^https?:\/\//i.test(raw))) return;
        const url = new URL(registry ? 'https://' + raw.replace(/^(oci|https?):\/\//i, '') : raw);
        if (!url.hostname || url.username || url.password || url.search || url.hash) return;
        return { host: url.host, path: url.pathname.replace(/^\/|\/$/g, ''), address: url.href.replace(/\/index\.yaml\/?$/i, '').replace(/\/$/, '') };
    } catch { return; }
}

export default function HelmRepoAddDialog({ onClose, onSuccess, registryHost = '' }: {
    onClose: () => void; onSuccess: () => void; registryHost?: string;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const { addNotification } = useNotification();
    const [address, setAddress] = useState(registryHost);
    const [registry, setRegistry] = useState(!!registryHost);
    const [name, setName] = useState('');
    const [priority, setPriority] = useState('100');
    const [busy, setBusy] = useState(false);
    const [preview, setPreview] = useState<any>();
    const [error, setError] = useState('');
    const parsed = parse(address, registry);
    const request = helmRepoSchema.safeParse({ name: name.trim(), url: parsed?.address, priority: Number(priority) });
    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, []);
    const change = (next: string, isRegistry: boolean) => {
        setPreview(undefined);
        setError('');
        setAddress(next);
        setRegistry(isRegistry);
    };
    const submit = async (save: boolean) => {
        if (busy || !parsed || registry) return;
        setBusy(true);
        setError('');
        try {
            if (save) {
                if (!request.success) { setError(request.error.issues[0].message); return; }
                await AddHelmRepository(request.data.name, parsed.address, request.data.priority);
                addNotification({ type: 'success', title: 'Repository added', message: request.data.name });
                onSuccess();
            } else {
                setPreview(await PreviewHelmIndex(parsed.address));
            }
        } catch (cause: any) {
            setError(cause?.message || String(cause));
        } finally { setBusy(false); }
    };
    return <dialog ref={dialog} className="helm-source" onCancel={onClose} aria-label="Add chart source">
        <h2>Add chart source</h2>
        <label>Source address
            <input className="data-field" spellCheck={false} value={address} autoComplete="off" autoFocus
                placeholder="https://charts.example.org or oci://registry.example.org/team/chart" disabled={busy}
                onChange={e => {
                    const next = e.target.value;
                    change(next, /^oci:\/\//i.test(next.trim()) || (registry && !/^https?:\/\//i.test(next.trim())));
                }} />
        </label>
        <div className="workspace-segment">
            <button type="button" disabled={busy} aria-pressed={!registry} onClick={() => change(address.replace(/^oci:/i, 'https:'), false)}>Helm index</button>
            <button type="button" disabled={busy} aria-pressed={registry} onClick={() => change(address, true)}>OCI registry</button>
        </div>
        {address && !parsed && <p className="inspection-message warning">Check the address. Leave credentials, query and fragment out of the URL.</p>}
        {registry ? <OCIRegistryLoginDialog key={parsed?.host || ''} host={parsed?.host || ''} path={parsed?.path || ''}
            onClose={onClose} onSuccess={onSuccess} /> : <form onSubmit={e => { e.preventDefault(); void submit(true); }}>
            <details className="my-2"><summary className="inspection-summary">Common repositories</summary>
                <div className="inspection-line">{Object.entries(popular).map(([key, value]) => <button key={key}
                    type="button" disabled={busy} className="inspection-link" onClick={() => { setName(key); change(value, false); }}>{key}</button>)}</div>
            </details>
            <div className="flex gap-3">
                <label className="min-w-0 flex-1">Repository name
                    <input className="data-field" value={name} placeholder="my-repo" required onChange={e => setName(e.target.value)} />
                </label>
                <label className="w-32">Priority
                    <input type="number" min={0} step={1} required className="data-field" value={priority} onChange={e => setPriority(e.target.value)} />
                </label>
            </div>
            <p className="inspection-message">Lower priorities are searched first. Preview reads index.yaml anonymously.</p>
            {parsed && <div className="inspection-card">
                <div className="inspection-line"><h3>{parsed.host}</h3>
                    <button type="button" className="workspace-control" onClick={() => submit(false)} disabled={busy}>Preview index</button>
                </div>
                <p className="inspection-message">{parsed.address}/index.yaml</p>
                {preview && <div role="status">
                    <p>{preview.host} · {preview.state}{preview.count > 0 && ' · ' + preview.count + ' charts'}</p>
                    {Object.entries(preview.charts || {}).map(([chart, versions]) =>
                        <p key={chart} className="inspection-message">{chart} · {(versions as string[]).join(', ')}</p>)}
                </div>}
            </div>}
            {error && <p role="alert" className="inspection-message warning">{error}</p>}
            <footer>
                <button type="button" className="workspace-control" onClick={onClose}>Cancel</button>
                <button type="submit" className="workspace-control primary" disabled={busy || !parsed}>Add repository</button>
            </footer>
        </form>}
    </dialog>;
}

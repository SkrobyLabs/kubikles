import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { ClipboardSetText } from 'wailsjs/runtime/runtime';
import {
    CreateCompanionInvitation, DisableCompanion, EnableCompanion, GetCompanionStatus,
    ListCompanionSessions, RevokeCompanionSession,
} from 'wailsjs/go/app/App';
import { LinkPhoneController, type CompanionConfig, type LinkPhoneState } from './linkPhoneController';

const desktopAPI = {
    getStatus: () => GetCompanionStatus(),
    enable: (config: CompanionConfig) => EnableCompanion(config),
    disable: () => DisableCompanion(),
    createInvitation: () => CreateCompanionInvitation(),
    listSessions: () => ListCompanionSessions(),
    revokeSession: (id: string) => RevokeCompanionSession(id),
};

const initialConfig: CompanionConfig = {
    bindAddress: '0.0.0.0:8443', advertisedOrigin: '', certificatePath: '', privateKeyPath: '',
};

export default function LinkPhoneDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const controller = useMemo(() => new LinkPhoneController(desktopAPI, { writeText: ClipboardSetText }), []);
    const [state, setState] = useState<LinkPhoneState>(controller.snapshot());
    const [config, setConfig] = useState<CompanionConfig>(initialConfig);
    const [qrError, setQRError] = useState('');
    const canvas = useRef<HTMLCanvasElement>(null);

    useEffect(() => controller.subscribe(setState), [controller]);
    useEffect(() => {
        if (open) controller.open();
        else controller.close();
    }, [controller, open]);
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
        if (open) window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [open, onClose]);
    useEffect(() => {
        if (!state.invitation || !canvas.current) return;
        setQRError('');
        void QRCode.toCanvas(canvas.current, state.invitation.url, { width: 180, margin: 1 })
            .catch(() => setQRError('Unable to render the invitation QR code. Create a new invitation and try again.'));
    }, [state.invitation]);
    useEffect(() => {
        if (!open || !state.invitation) return;
        const timer = window.setInterval(() => setState(controller.snapshot()), 1_000);
        return () => window.clearInterval(timer);
    }, [controller, open, state.invitation]);

    if (!open) return null;
    const locked = state.status.enabled || !!state.pending;
    const expiresIn = state.invitation ? Math.max(0, Math.ceil((state.invitation.expiresAt - Date.now()) / 1_000)) : 0;
    const update = (field: keyof CompanionConfig, value: string) => setConfig(current => ({ ...current, [field]: value }));
    const close = () => { controller.close(); onClose(); };

    return (
        <div className="fixed inset-0 z-[100] flex items-center justify-center" role="dialog" aria-modal="true" aria-labelledby="link-phone-title">
            <button className="absolute inset-0 bg-black/50" aria-label="Close Link phone" onClick={close} />
            <div className="relative max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-border bg-surface p-6 shadow-xl">
                <div className="mb-5 flex items-start justify-between gap-4">
                    <div>
                        <h2 id="link-phone-title" className="text-lg font-semibold">Link phone</h2>
                        <p className="mt-1 text-sm text-gray-400">Create a trusted HTTPS connection for a phone browser.</p>
                    </div>
                    <button className="rounded p-1 text-gray-400 hover:bg-white/10 hover:text-white" onClick={close} aria-label="Close Link phone">×</button>
                </div>

                {state.error && <div className="mb-4 rounded border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200" role="alert">{state.error}</div>}
                <div className="mb-5 rounded border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">
                    Your phone must be able to reach this address independently. Use a certificate whose name and chain the phone already trusts. Kubikles does not provide HTTP fallback or bypass certificate trust.
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="text-sm">Bind address
                        <input value={config.bindAddress} disabled={locked} onChange={event => update('bindAddress', event.target.value)} className="mt-1 w-full rounded border border-border bg-background p-2" placeholder="0.0.0.0:8443" />
                    </label>
                    <label className="text-sm">Advertised HTTPS origin
                        <input value={config.advertisedOrigin} disabled={locked} onChange={event => update('advertisedOrigin', event.target.value)} className="mt-1 w-full rounded border border-border bg-background p-2" placeholder="https://phone.example:8443" />
                    </label>
                    <label className="text-sm">Certificate path
                        <input value={config.certificatePath} disabled={locked} onChange={event => update('certificatePath', event.target.value)} className="mt-1 w-full rounded border border-border bg-background p-2" />
                    </label>
                    <label className="text-sm">Private key path
                        <input value={config.privateKeyPath} disabled={locked} onChange={event => update('privateKeyPath', event.target.value)} className="mt-1 w-full rounded border border-border bg-background p-2" />
                    </label>
                </div>

                <div className="mt-4 flex flex-wrap gap-2">
                    {!state.status.enabled ? (
                        <button className="rounded bg-primary px-3 py-2 text-sm font-medium text-white disabled:opacity-50" disabled={!!state.pending} onClick={() => void controller.enable(config)}>
                            {state.pending === 'enable' ? 'Enabling…' : 'Enable companion'}
                        </button>
                    ) : (
                        <button className="rounded bg-red-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50" disabled={!!state.pending} onClick={() => void controller.disable()}>
                            {state.pending === 'disable' ? 'Disabling…' : 'Disable companion'}
                        </button>
                    )}
                    {state.status.enabled && <span className="self-center text-sm text-green-400">Listening at {state.status.advertisedOrigin}</span>}
                </div>

                {state.status.enabled && <section className="mt-6 border-t border-border pt-5" aria-label="Phone invitation">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-medium">Pair a phone</h3>
                        <button className="rounded border border-border px-3 py-1.5 text-sm hover:bg-white/10 disabled:opacity-50" disabled={!!state.pending} onClick={() => void controller.createInvitation()}>
                            {state.pending === 'invitation' ? 'Creating…' : state.invitation ? 'New invitation' : 'Create invitation'}
                        </button>
                    </div>
                    {state.invitation && <div className="mt-3 flex flex-wrap items-center gap-4">
                        <canvas ref={canvas} className="rounded bg-white p-2" aria-label="Pairing QR code" />
                        <div className="min-w-0 flex-1">
                            <p className="text-sm text-gray-400">Expires in {expiresIn}s. The URL is shown only in this dialog.</p>
                            {qrError && <p className="mt-1 text-sm text-red-300">{qrError}</p>}
                            <button className="mt-2 rounded border border-border px-3 py-1.5 text-sm hover:bg-white/10" onClick={() => void controller.copyInvitation()}>Copy invitation URL</button>
                        </div>
                    </div>}
                </section>}

                {state.status.enabled && <section className="mt-6 border-t border-border pt-5" aria-label="Paired phones">
                    <h3 className="font-medium">Paired phones</h3>
                    {state.sessions.length === 0 ? <p className="mt-2 text-sm text-gray-400">No phones are paired.</p> : (
                        <ul className="mt-2 space-y-2">{state.sessions.map(session => <li key={session.id} className="flex flex-wrap items-center justify-between gap-2 rounded bg-background p-3 text-sm">
                            <span><strong>{session.label || 'Phone'}</strong>{session.browser && ` · ${session.browser}`}<br /><span className="text-gray-400">Paired {new Date(session.pairedAt).toLocaleString()} · Last seen {new Date(session.lastSeen).toLocaleString()}</span></span>
                            <button className="rounded border border-red-500/50 px-2 py-1 text-red-300 hover:bg-red-500/10 disabled:opacity-50" disabled={!!state.pending} onClick={() => void controller.revokeSession(session.id)}>Revoke</button>
                        </li>)}</ul>
                    )}
                </section>}
            </div>
        </div>
    );
}

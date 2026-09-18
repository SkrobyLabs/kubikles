import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { ClipboardSetText } from 'wailsjs/runtime/runtime';
import {
    CreateCompanionInvitation, DisableCompanion, EnableCompanion, GetCompanionStatus,
    ListCompanionSessions, RevokeCompanionSession, GetCompanionSetupInfo,
    PrepareCompanionTrust, ExportCompanionTrust, ResetCompanionTrust,
} from 'wailsjs/go/app/App';
import { LinkPhoneController, type CompanionConfig, type LinkPhoneState } from './linkPhoneController';

const desktopAPI = {
    getStatus: () => GetCompanionStatus(),
    enable: (config: CompanionConfig) => EnableCompanion(config),
    disable: () => DisableCompanion(),
    createInvitation: () => CreateCompanionInvitation(),
    listSessions: () => ListCompanionSessions(),
    revokeSession: (id: string) => RevokeCompanionSession(id),
    getSetupInfo: () => GetCompanionSetupInfo(),
    prepareTrust: (host: string) => PrepareCompanionTrust(host),
    exportTrust: (format: 'cer' | 'mobileconfig') => ExportCompanionTrust(format),
    resetTrust: () => ResetCompanionTrust(),
};

const initialConfig: CompanionConfig = {
    bindAddress: '0.0.0.0:8443', advertisedOrigin: '', certificatePath: '', privateKeyPath: '',
    certificateMode: 'managed',
};

export function TrustInstallationInstructions() {
    return <section className="mt-3 space-y-2 text-gray-300" aria-label="Phone trust installation help">
        <p className="text-sm">After saving the certificate, choose your phone for step-by-step installation help. Reopen the exact HTTPS address before pairing.</p>
        <details className="rounded border border-border p-3">
            <summary className="cursor-pointer font-medium text-white">iPhone and iPad installation help</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
                <li>Save the <code>.mobileconfig</code> profile, then AirDrop it from your own desktop and accept it on the phone.</li>
                <li>Open <strong>Settings → General → VPN &amp; Device Management → Kubikles Companion Trust → Install</strong>. <strong>Profile Downloaded → Install</strong> is an optional shortcut while it is available.</li>
                <li>Then open <strong>Settings → General → About → Certificate Trust Settings</strong> and enable full trust for this exact Kubikles root.</li>
                <li>Reopen the exact HTTPS address without accepting a certificate warning, then return here to pair.</li>
            </ol>
            <p className="mt-2 text-sm">Email is also suitable: send the saved profile as an attachment to your own private account already signed in to Mail on the phone.</p>
        </details>
        <details className="rounded border border-border p-3">
            <summary className="cursor-pointer font-medium text-white">Android installation help</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
                <li>Transfer the saved <code>.cer</code> file to the phone.</li>
                <li>In the Android certificate installer, choose <strong>CA certificate</strong>, then select the file. Do not choose Wi-Fi or user/client certificate.</li>
                <li>Menu names vary by device and managed-device policy. If the CA option is missing, consult the device vendor or administrator.</li>
                <li>Reopen the exact HTTPS address without accepting a certificate warning, then return here to pair.</li>
            </ol>
            <p className="mt-2 text-sm">Some Android apps do not trust user-installed roots. This guide only helps establish the phone browser connection.</p>
        </details>
        <p className="text-sm">Developer Mode is not required. If no profile appears, check Profile Downloaded while it is available, then General → VPN &amp; Device Management. Certificate Trust Settings shows a Kubikles switch only when an additional root is installed. If the profile is installed but no Kubikles root switch appears, contact support with the exported profile and certificate for inspection. If the page still warns, verify the phone opened the same address prepared above.</p>
    </section>;
}

export default function LinkPhoneDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const controller = useMemo(() => new LinkPhoneController(desktopAPI, { writeText: ClipboardSetText }), []);
    const [state, setState] = useState<LinkPhoneState>(controller.snapshot());
    const [config, setConfig] = useState<CompanionConfig>(initialConfig);
    const [editedHost, setManagedHost] = useState<string | undefined>();
    const managedHost = editedHost ?? state.trust?.leafHost ?? '';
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
    const managed = config.certificateMode !== 'advanced';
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
                    Your phone must be able to reach this address independently. Kubikles never provides HTTP fallback and never asks you to bypass a browser certificate warning.
                </div>

                {!state.status.enabled && <div className="mb-4 flex gap-4 text-sm" role="radiogroup" aria-label="Certificate setup">
                    <label><input type="radio" checked={managed} disabled={!!state.pending || !state.setup?.managedAvailable} onChange={() => update('certificateMode', 'managed')} /> Guided Kubikles trust</label>
                    <label><input type="radio" checked={!managed} disabled={!!state.pending} onChange={() => update('certificateMode', 'advanced')} /> Advanced certificates</label>
                </div>}

                {managed && !state.status.enabled && !state.setup?.managedAvailable ? <div className="rounded border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">{state.setup?.managedError || 'Managed companion trust is unavailable. Use Advanced certificates.'}</div> : managed && !state.status.enabled ? <section className="space-y-3" aria-label="Address and trust setup">
                    <label className="text-sm">Phone HTTPS name or LAN IP
                        <input value={managedHost} disabled={locked} onChange={event => setManagedHost(event.target.value)} className="mt-1 w-full rounded border border-border bg-background p-2" placeholder="192.168.1.20 or kubikles.local" />
                    </label>
                    {state.setup?.addresses?.length ? <div className="flex flex-wrap gap-2">{state.setup.addresses.map(address => <button key={`${address.interface}-${address.address}`} className="rounded border border-border px-2 py-1 text-sm hover:bg-white/10" disabled={locked} onClick={() => setManagedHost(address.address)}>{address.label}</button>)}</div> : null}
                    <button className="rounded bg-primary px-3 py-2 text-sm font-medium text-white disabled:opacity-50" disabled={!managedHost || !!state.pending} onClick={() => void controller.prepareTrust(managedHost)}>{state.pending === 'prepare' ? 'Preparing…' : state.trust ? 'Use certificate for this address' : 'Create certificate'}</button>
                    {state.trust && <div className="rounded border border-border p-3 text-sm">
                        <p className="mb-2 font-medium text-green-400">Saved certificate — reused when you start companion.</p><p><strong>{state.trust.label}</strong><br />SHA-256: <code className="break-all">{state.trust.fingerprint}</code><br />Root expires {new Date(state.trust.expiresAt).toLocaleDateString()}.</p>
                        <p className="mt-2 text-gray-300">Trust this root only for your Kubikles desktop. Export contains the public root only; it is not a pairing token.</p>
                        <div className="mt-3 flex flex-wrap gap-2"><button className="rounded border border-border px-3 py-1.5 hover:bg-white/10" disabled={!!state.pending} onClick={() => void controller.exportTrust('mobileconfig')}>Save iPhone profile</button><button className="rounded border border-border px-3 py-1.5 hover:bg-white/10" disabled={!!state.pending} onClick={() => void controller.exportTrust('cer')}>Save Android certificate</button><button className="rounded border border-red-500/50 px-3 py-1.5 text-red-300 hover:bg-red-500/10" disabled={!!state.pending} onClick={() => { if (window.confirm('Create a new Kubikles certificate? Existing phones must remove the old root and install the new one.')) void controller.replaceTrust(managedHost); }}>Create new certificate</button></div>
                        <details className="mt-3"><summary className="cursor-pointer">Install certificate on another phone</summary><TrustInstallationInstructions /></details>
                    </div>}
                </section> : !state.status.enabled ? <div className="grid gap-3 sm:grid-cols-2">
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
                </div> : null}

                <div className="mt-4 flex flex-wrap gap-2">
                    {!state.status.enabled ? (
                        <button className="rounded bg-primary px-3 py-2 text-sm font-medium text-white disabled:opacity-50" disabled={!!state.pending || (managed && (!state.trust || !managedHost))} onClick={() => void controller.enable(managed ? { ...config, certificateMode: 'managed', advertisedOrigin: managedHost } : { ...config, certificateMode: 'advanced' })}>
                            {state.pending === 'enable' ? 'Starting…' : 'Start companion'}
                        </button>
                    ) : (
                        <button className="rounded bg-red-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50" disabled={!!state.pending} onClick={() => void controller.disable()}>
                            {state.pending === 'disable' ? 'Stopping…' : 'Stop companion'}
                        </button>
                    )}
                    {state.status.enabled && <span className="self-center text-sm text-green-400">Listening at {state.status.advertisedOrigin}</span>}
                </div>

                {state.status.enabled && <details className="mt-6 border-t border-border pt-5" aria-label="Phone invitation"><summary className="cursor-pointer font-medium">Pair a phone</summary><p className="mt-2 text-sm text-gray-400">Pairing is separate from the saved certificate. Phone sessions end when Kubikles stops; create an invitation to reconnect without reinstalling trust.</p>
                    {managed && state.trust && <div className="mt-3 flex gap-2"><button disabled={!!state.pending} onClick={() => void controller.exportTrust('mobileconfig')}>Save iPhone profile</button><button disabled={!!state.pending} onClick={() => void controller.exportTrust('cer')}>Save Android certificate</button></div>}
                    {managed && <TrustInstallationInstructions />}
                    {state.stage !== 'pair' && <div className="mb-4 rounded border border-border p-3 text-sm"><strong>Open HTTPS first.</strong><p className="mt-1">Open {state.status.advertisedOrigin}/companion/ on the phone. It must open without a certificate warning. This acknowledgement is not proof that Kubikles can verify remotely.</p><button className="mt-2 rounded border border-border px-3 py-1.5 hover:bg-white/10" onClick={() => controller.setStage('pair')}>It opened without a warning</button></div>}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-medium">Pair a phone</h3>
                        <button className="rounded border border-border px-3 py-1.5 text-sm hover:bg-white/10 disabled:opacity-50" disabled={!!state.pending || state.stage !== 'pair'} onClick={() => void controller.createInvitation()}>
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
                </details>}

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

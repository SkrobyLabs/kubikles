import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { BrowserOpenURL, ClipboardSetText } from 'wailsjs/runtime/runtime';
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

const buttonClass = 'rounded border border-border px-3 py-2 text-sm hover:bg-white/10 disabled:opacity-50';
const inputClass = 'mt-1 w-full rounded border border-border bg-background p-2';

export function CompanionError({ message }: { message: string }) {
    const detailsMarker = message.indexOf('Details: ');
    const guidance = detailsMarker < 0 ? message : message.slice(0, detailsMarker).trim();
    const details = detailsMarker < 0 ? '' : message.slice(detailsMarker + 'Details: '.length);
    const [summary, ...steps] = guidance.split(/\n\s*\n/);

    return <div className="mb-4 space-y-3 rounded border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200" role="alert">
        <p className="font-medium break-words">{summary}</p>
        {steps.map((step, index) => <p key={index} className="break-words">{step}</p>)}
        {details && <div className="border-t border-red-500/20 pt-2">
            <p className="text-xs font-medium">Technical details</p>
            <pre className="mt-2 whitespace-pre-wrap break-words text-xs">{details}</pre>
        </div>}
    </div>;
}

function HTTPSQRCode({ url }: { url: string }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const [error, setError] = useState(false);

    useEffect(() => {
        let active = true;
        setError(false);
        if (canvas.current) {
            void QRCode.toCanvas(canvas.current, url, { width: 180, margin: 4 })
                .catch(() => { if (active) setError(true); });
        }
        return () => { active = false; };
    }, [url]);

    return <div className="mt-3 flex flex-wrap items-center gap-4">
        <canvas ref={canvas} hidden={error} className="rounded bg-white" role="img" aria-label="QR code to open companion HTTPS page" />
        <p>{error ? 'Unable to render the QR code. Open the HTTPS address above in your phone browser.' : 'Scan with your phone camera to open this HTTPS address in its browser.'}</p>
    </div>;
}

export default function LinkPhoneDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const controller = useMemo(() => new LinkPhoneController(desktopAPI, { writeText: ClipboardSetText }, undefined, BrowserOpenURL), []);
    const [state, setState] = useState<LinkPhoneState>(controller.snapshot());
    const [config, setConfig] = useState<CompanionConfig>(initialConfig);
    const [editedHost, setManagedHost] = useState<string | undefined>();
    const managedHost = editedHost ?? state.trust?.leafHost ?? '';
    const [qrError, setQRError] = useState('');
    const canvas = useRef<HTMLCanvasElement>(null);
    const title = useRef<HTMLHeadingElement>(null);
    const busy = !!state.pending;
    const managed = config.certificateMode !== 'advanced';
    const configuredManaged = state.configuredConfig?.certificateMode !== 'advanced';
    const certificateReady = !!state.configuredConfig || !!state.trust;
    const certificateWizard = state.wizard === 'certificate';
    const pairingWizard = state.wizard === 'pairing';

    useEffect(() => controller.subscribe(setState), [controller]);
    useEffect(() => {
        if (open) controller.open();
        else controller.close();
        return () => controller.close();
    }, [controller, open]);
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || controller.snapshot().pending) return;
            if (controller.snapshot().wizard) controller.returnToOverview();
            else { controller.close(); onClose(); }
        };
        if (open) window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [controller, open, onClose]);
    useEffect(() => { title.current?.focus(); }, [open, state.wizard, state.wizardComplete]);
    useEffect(() => {
        let active = true;
        setQRError('');
        if (state.invitation && canvas.current) {
            void QRCode.toCanvas(canvas.current, state.invitation.url, { width: 180, margin: 1 })
                .catch(() => { if (active) setQRError('Unable to render the QR code. Copy the invitation URL or create a new invitation.'); });
        }
        return () => { active = false; };
    }, [state.invitation?.url]);
    useEffect(() => {
        if (!open || !state.invitation) return;
        const timer = window.setInterval(() => setState(controller.snapshot()), 1_000);
        return () => window.clearInterval(timer);
    }, [controller, open, state.invitation?.url]);

    if (!open) return null;
    const httpsURL = `${state.status.advertisedOrigin.replace(/\/+$/, '')}/companion/`;
    const expiresIn = state.invitation ? Math.max(0, Math.ceil((state.invitation.expiresAt - Date.now()) / 1_000)) : 0;
    const update = (field: keyof CompanionConfig, value: string) => setConfig(current => ({ ...current, [field]: value }));
    const close = () => {
        if (busy) return;
        if (state.wizard) controller.returnToOverview();
        else { controller.close(); onClose(); }
    };
    const certificateAction = 'Manage certificate';
    const wizardTitle = certificateWizard ? certificateAction : 'Pair phone';
    const exports = <div className="flex flex-wrap gap-2">
        <button className={buttonClass} disabled={busy} onClick={() => void controller.exportTrust('mobileconfig')}>Save iPhone profile</button>
        <button className={buttonClass} disabled={busy} onClick={() => void controller.exportTrust('cer')}>Save Android certificate</button>
    </div>;

    return <div className="fixed inset-0 z-[100] flex items-center justify-center" role="dialog" aria-modal="true" aria-labelledby="link-phone-title">
        <button className="absolute inset-0 bg-black/50" disabled={busy} aria-label={state.wizard ? 'Return to Link phone' : 'Close Link phone'} onClick={close} />
        <div className={`relative max-h-[90vh] w-full ${state.wizard ? 'max-w-2xl' : 'max-w-lg'} overflow-y-auto rounded-lg border border-border bg-surface p-6 shadow-xl`}>
            <div className="mb-5 flex items-start justify-between gap-4">
                <h2 ref={title} tabIndex={-1} id="link-phone-title" className="text-lg font-semibold">{state.wizard ? wizardTitle : 'Link phone'}</h2>
                <button className={buttonClass} disabled={busy} onClick={close}>{state.wizard ? state.wizardComplete ? 'Done' : 'Cancel' : 'Close'}</button>
            </div>
            {state.error && <CompanionError message={state.error} />}
            {busy && <p className="mb-3 text-sm text-gray-300" role="status">{({ prepare: 'Generating certificate…', reset: 'Regenerating certificate…', enable: 'Starting companion…', disable: 'Stopping companion…', export: 'Saving certificate…', invitation: 'Creating invitation…', preview: 'Opening mobile preview…', revoke: 'Revoking phone…', setup: 'Loading setup…' })[state.pending!]} Please wait before leaving.</p>}

            {!state.wizard && <div className="space-y-4">
                <div className="space-y-1 text-sm" aria-label="Companion status">
                    <p>Companion: {state.status.enabled ? 'Running' : 'Stopped'}</p>
                    {state.status.enabled && <p className="break-all">{state.status.advertisedOrigin}</p>}
                    <p>Certificate: {!configuredManaged ? `Configured certificate for ${state.configuredConfig?.advertisedOrigin}` : state.trust ? `Saved certificate for ${state.trust.leafHost || state.trust.label}` : state.status.enabled ? 'Configured for the active companion' : 'Not generated'}</p>
                </div>
                {state.continuePairing && <p className="text-sm">{certificateReady ? 'Certificate ready. Continue pairing when you are ready.' : 'Generate a certificate to continue pairing, or use advanced certificates in setup.'}</p>}
                <div className="flex flex-wrap gap-2">
                    <button className={buttonClass} disabled={busy} onClick={() => controller.startWizard('pairing')}>{state.continuePairing && certificateReady ? 'Continue pairing' : 'Pair phone'}</button>
                    <button className={buttonClass} disabled={busy} onClick={() => controller.startWizard('certificate')}>{certificateAction}</button>
                    {state.status.enabled && <button className={buttonClass} disabled={busy} onClick={() => void controller.disable()}>Stop companion</button>}
                </div>
                <section className="space-y-2 rounded border border-border p-3" aria-label="Mobile preview">
                    <h3 className="font-medium">Mobile preview</h3>
                    <p className="text-sm text-gray-300">Test the phone layout in your desktop browser. It uses your live clusters; actions change real resources.</p>
                    {state.status.enabled ? <>
                        <button className={buttonClass} disabled={busy} onClick={() => void controller.openMobilePreview()}>Open mobile preview</button>
                        <p className="text-sm text-gray-400">Your desktop browser must trust the Companion certificate, just like your phone.</p>
                    </> : <p className="text-sm text-gray-400">Use Pair phone to set up and start Companion, then open the preview here.</p>}
                </section>
                <section aria-label="Paired phones">
                    <h3 className="font-medium">Paired phones</h3>
                    {!state.sessions.length ? <p className="mt-2 text-sm text-gray-400">No phones are paired.</p> : <ul className="mt-2 max-h-48 space-y-2 overflow-y-auto">{state.sessions.map(session => <li key={session.id} className="flex items-center justify-between gap-2 rounded bg-background p-3 text-sm">
                        <span><strong>{session.label || 'Phone'}</strong>{session.browser && ` · ${session.browser}`}</span>
                        <button className={buttonClass} disabled={busy} onClick={() => void controller.revokeSession(session.id)}>Revoke</button>
                    </li>)}</ul>}
                </section>
            </div>}

            {certificateWizard && !state.wizardComplete && <section className="space-y-4" aria-label="Certificate setup">
                {state.continuePairing && <p>Generate or set a certificate before pairing. Done will return you to Link phone to continue pairing.</p>}
                {managed && state.replacingTrust && <p className="rounded border border-amber-500/30 p-3 text-sm">Regenerating replaces your saved root. Existing phones must remove the old root and install the new one. Stopping companion also disconnects paired phones.</p>}
                {state.status.enabled ? <div className="space-y-3"><p>Stop companion before changing its certificate.</p><button className={buttonClass} disabled={busy} onClick={() => void controller.disable()}>Stop companion and continue</button></div> : <>
                    <div className="flex gap-4 text-sm" role="radiogroup" aria-label="Certificate mode">
                        <label><input type="radio" checked={managed} disabled={busy} onChange={() => update('certificateMode', 'managed')} /> Generate Kubikles certificate</label>
                        <label><input type="radio" checked={!managed} disabled={busy} onChange={() => update('certificateMode', 'advanced')} /> Set existing certificate</label>
                    </div>
                    {managed ? <>
                    {!state.setup?.managedAvailable && <p className="text-sm text-amber-200">{state.setup?.managedError || 'Guided certificate setup is not available yet.'} <button className={buttonClass} disabled={busy} onClick={() => void controller.refreshSetup()}>Retry setup</button></p>}
                    <label className="block text-sm">Phone HTTPS name or LAN IP<input value={managedHost} disabled={busy} onChange={event => setManagedHost(event.target.value)} className={inputClass} placeholder="192.168.1.20 or kubikles.local" /></label>
                    <div className="flex flex-wrap gap-2">{state.setup?.addresses?.map(address => <button key={`${address.interface}-${address.address}`} className={buttonClass} disabled={busy} onClick={() => setManagedHost(address.address)}>{address.label}</button>)}</div>
                    <p className="text-sm text-gray-400">Choose an address your phone can reach on your network.</p>
                    <button className={buttonClass} disabled={busy || !managedHost.trim() || !state.setup?.managedAvailable} onClick={() => {
                        update('certificateMode', 'managed');
                        void (state.replacingTrust && state.trust ? controller.replaceTrust(managedHost.trim()) : controller.prepareTrust(managedHost.trim()));
                    }}>{state.error ? 'Retry' : state.replacingTrust ? 'Regenerate certificate' : 'Generate certificate'}</button>
                    </> : <>
                        <div className="grid gap-3 sm:grid-cols-2">{([
                            ['bindAddress', 'Bind address'], ['advertisedOrigin', 'Advertised HTTPS origin'], ['certificatePath', 'Certificate path'], ['privateKeyPath', 'Private key path'],
                        ] as const).map(([field, label]) => <label key={field} className="text-sm">{label}<input value={config[field]} disabled={busy} onChange={event => update(field, event.target.value)} className={inputClass} /></label>)}</div>
                        <p className="text-sm text-gray-400">Pairing will use these settings. The certificate files are checked when companion starts.</p>
                        <button className={buttonClass} disabled={busy} onClick={() => controller.configureCertificate(config)}>Set certificate</button>
                    </>}
                </>}
            </section>}

            {certificateWizard && state.wizardComplete && <section className="space-y-4" aria-label="Certificate complete">
                <h3 className="font-medium text-green-400">{!configuredManaged ? 'Certificate configured' : state.replacingTrust ? 'Certificate regenerated' : 'Certificate generated'}</h3>
                <p>{configuredManaged ? 'The certificate is saved. Install it on your phone during the pairing wizard.' : 'Pairing will use the configured certificate and HTTPS address.'}</p>
                {configuredManaged && state.trust && <p className="text-sm">{state.trust.label}<br />Address: {state.trust.leafHost}<br />SHA-256: <code className="break-all">{state.trust.fingerprint}</code><br />Root expires {new Date(state.trust.expiresAt).toLocaleDateString()}.</p>}
                {configuredManaged ? exports : <p className="break-all text-sm">{state.configuredConfig?.advertisedOrigin}</p>}
                <button className={buttonClass} disabled={busy} onClick={() => controller.returnToOverview()}>Done</button>
            </section>}

            {pairingWizard && state.wizardComplete && <section className="space-y-4" aria-label="Pairing complete"><h3 className="font-medium text-green-400">Phone paired successfully</h3><p>Your phone is connected. Phone sessions end when Kubikles stops.</p><button className={buttonClass} onClick={() => controller.returnToOverview()}>Done</button></section>}
            {pairingWizard && !state.wizardComplete && <section className="space-y-4" aria-label="Phone pairing setup">
                <p className="text-sm text-gray-400">{!state.status.enabled ? 'Step 1 of 3: Start companion' : state.stage !== 'pair' ? 'Step 2 of 3: Trust and verify HTTPS' : 'Step 3 of 3: Connect your phone'}</p>
                {!state.status.enabled ? <>
                    <p>Use the configured certificate for {state.configuredConfig?.advertisedOrigin || state.trust?.leafHost}.</p>
                    <button className={buttonClass} disabled={busy} onClick={() => void controller.startConfiguredCompanion()}>Start companion</button>
                </> : state.stage !== 'pair' ? <>
                    {configuredManaged && state.trust && <>{exports}<TrustInstallationInstructions /></>}
                    <div className="rounded border border-border p-3 text-sm"><strong>Open HTTPS first.</strong><p className="mt-1 break-all">Open {httpsURL} on the phone. It must open without a certificate warning. Kubikles cannot verify this remotely.</p><HTTPSQRCode url={httpsURL} /></div>
                    <button className={buttonClass} disabled={busy} onClick={() => controller.setStage('pair')}>It opened without a warning</button>
                </> : <>
                    <p>Scan the invitation with your phone and finish connecting in its browser.</p>
                    <button className={buttonClass} disabled={busy} onClick={() => void controller.createInvitation()}>{state.invitation ? 'New invitation' : 'Create invitation'}</button>
                    {state.invitation ? <div className="flex flex-wrap items-center gap-4">
                        <canvas ref={canvas} className="rounded bg-white p-2" aria-label="Pairing QR code" />
                        <div className="min-w-0 flex-1"><p className="text-sm">Expires in {expiresIn}s. Waiting for your phone to connect…</p>{qrError && <p role="alert" className="text-sm text-red-300">{qrError}</p>}<button className={buttonClass} onClick={() => void controller.copyInvitation()}>Copy invitation URL</button></div>
                    </div> : <p className="text-sm text-gray-400">Invitations expire automatically. Create a new invitation to try again.</p>}
                    <button className={buttonClass} disabled={busy} onClick={() => controller.setStage('https')}>Back to HTTPS check</button>
                </>}
            </section>}
        </div>
    </div>;
}

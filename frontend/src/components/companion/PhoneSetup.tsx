import { useEffect, useRef, useState } from 'react';
import { ArrowDownTrayIcon, CheckIcon, ClipboardIcon, LockClosedIcon, SignalIcon } from '@heroicons/react/24/outline';
import QRCode from 'qrcode';
import { isWindowsPlatform } from '~/utils/platform';
import type { CompanionConfig, CompanionStatus, CompanionTrustMetadata, LinkPhoneState, TLSFileField } from './linkPhoneController';

export function TrustIdentity({ trust }: { trust: CompanionTrustMetadata }) {
    return <details className="phone-details" open>
        <summary>Certificate details</summary>
        <div className="space-y-1">
            <p>{trust.label}</p>
            <p>Root expires {new Date(trust.expiresAt).toLocaleDateString()}</p>
            <p className="phone-muted">SHA-256 fingerprint</p>
            <code className="block select-all break-all text-xs">{trust.fingerprint}</code>
        </div>
    </details>;
}

type InstallProps = {
    onSave?: (format: 'cer' | 'mobileconfig') => void;
    busy?: boolean;
    trust?: CompanionTrustMetadata;
};

export function TrustInstallationInstructions({ onSave, busy, trust }: InstallProps) {
    return <section className="space-y-3" aria-label="Phone trust installation help">
        <div>
            <h3>Install the certificate on your phone</h3>
            <p className="phone-muted">Choose your device. Only install a root you created on a computer you trust. It can vouch for other sites, too.</p>
        </div>
        {trust && <TrustIdentity trust={trust} />}
        <details className="phone-details" name="phone-os">
            <summary>iPhone and iPad installation help</summary>
            <div className="space-y-3">
                <button type="button" disabled={busy} onClick={() => onSave?.('mobileconfig')}><ArrowDownTrayIcon />Save iPhone profile</button>
                <ol>
                    <li>{isWindowsPlatform()
                        ? 'Transfer the saved .mobileconfig file through a private, trusted account you can open in Mail on your iPhone.'
                        : 'Save the .mobileconfig file and AirDrop it from your own desktop, or use a private account in Mail on your phone.'}</li>
                    <li>Open the profile, then go to <strong>Settings → General → VPN &amp; Device Management → Kubikles Companion Trust → Install</strong>.</li>
                    <li>In <strong>Settings → General → About → Certificate Trust Settings</strong>, enable full trust for this exact root.</li>
                </ol>
                <p className="phone-muted">Developer Mode is not required. Look for Profile Downloaded in Settings. If the profile is installed but its trust switch is missing, contact support.</p>
            </div>
        </details>
        <details className="phone-details" name="phone-os">
            <summary>Android installation help</summary>
            <div className="space-y-3">
                <button type="button" disabled={busy} onClick={() => onSave?.('cer')}><ArrowDownTrayIcon />Save Android certificate</button>
                <ol>
                    <li>Transfer the saved .cer file by USB or through a trusted private account on your phone.</li>
                    <li>Search Android Settings for <strong>Install a certificate</strong> and choose <strong>CA certificate</strong>. Do not choose Wi-Fi or user/client certificate.</li>
                    <li>Select the .cer file. If your phone does not allow installing a CA, check with your device administrator.</li>
                </ol>
            </div>
        </details>
        <p className="phone-muted">After installation, choose Check HTTPS, then open the address on your phone. Stop if the browser shows a security warning.</p>
    </section>;
}

interface AddressProps {
    state: LinkPhoneState;
    host: string;
    onHost: (value: string) => void;
    config: CompanionConfig;
    onConfig: (value: CompanionConfig) => void;
    onBrowse: (field: TLSFileField) => void;
    onRefresh: () => void;
    onRemove: () => void;
}

export function CertificateFields({ state, host, onHost, config, onConfig, onBrowse, onRefresh, onRemove }: AddressProps) {
    const managed = config.certificateMode !== 'advanced';
    const addresses = state.setup?.addresses ?? [];
    const trimmed = host.trim();
    const isName = /[a-z]/i.test(trimmed) && !trimmed.includes(':');
    return <fieldset disabled={!!state.pending} className="min-w-0 space-y-3">
        <div role="radiogroup" aria-label="Certificate mode" className="flex flex-wrap gap-x-5 gap-y-1">
            <label><input type="radio" name="phone-mode" checked={managed} onChange={() => onConfig({ ...config, certificateMode: 'managed' })} /> Kubikles certificate</label>
            <label><input type="radio" name="phone-mode" checked={!managed} onChange={() => onConfig({ ...config, certificateMode: 'advanced' })} /> Set existing certificate</label>
        </div>
        {managed ? <>
            {state.setup?.managedError && <p role="alert" className="phone-warning">{state.setup.managedError} You can also use an existing certificate.</p>}
            <div>
                <div className="flex items-center justify-between gap-2">
                    <h3>Choose a network address</h3>
                    <button type="button" className="phone-link" onClick={onRefresh}>Refresh</button>
                </div>
                <p className="phone-muted">Use the network your phone is on. Choose a VPN address only if your phone uses that VPN.</p>
            </div>
            {!!addresses.length && <div className="phone-addresses" role="group" aria-label="Detected addresses">
                {addresses.map(item => <button type="button" key={item.address}
                    aria-pressed={item.address === trimmed} onClick={() => onHost(item.address)}>
                    {item.address === trimmed ? <CheckIcon /> : <SignalIcon />}
                    <span className="min-w-0"><strong>{item.interface}</strong><code className="block text-xs">{item.address}</code></span>
                </button>)}
            </div>}
            <label className="block">Phone HTTPS name or LAN IP
                <input type="text" name="phone-host" value={host} autoComplete="off" autoCapitalize="off"
                    spellCheck={false} placeholder="192.168.1.20 or kubikles.local" required
                    onChange={event => onHost(event.target.value)} />
            </label>
            {isName && <p className="phone-warning">A DNS name listens on all network interfaces on port 8443. Choose a LAN IP to limit access to that interface.</p>}
            {state.trust && <>
                <p className="phone-muted">Changing the address keeps the trusted root. Phones that already trust it can skip installation.</p>
                <TrustIdentity trust={state.trust} />
            </>}
            {(state.trust || state.setup?.managedError) && <button type="button" className="phone-link phone-danger" onClick={onRemove}>Remove saved certificate…</button>}
        </> : <>
            <div className="grid gap-3 sm:grid-cols-2">
                {([
                    ['bindAddress', 'Bind address', '192.168.1.20:8443'],
                    ['advertisedOrigin', 'Advertised HTTPS origin', 'https://phone.example:8443'],
                    ['certificatePath', 'Certificate path', isWindowsPlatform() ? 'C:\\certs\\phone.pem' : '/path/to/phone.pem'],
                    ['privateKeyPath', 'Private key path', isWindowsPlatform() ? 'C:\\certs\\phone-key.pem' : '/path/to/phone-key.pem'],
                ] as const).map(([field, label, placeholder]) => <div key={field} className="min-w-0">
                    <label htmlFor={'phone-' + field}>{label}</label>
                    <div className="phone-file-row">
                        <input id={'phone-' + field} type="text" value={config[field]} required autoComplete="off" spellCheck={false}
                            placeholder={placeholder} onChange={event => onConfig({ ...config, [field]: event.target.value })} />
                        {(field === 'certificatePath' || field === 'privateKeyPath') && <button type="button"
                            aria-label={field === 'certificatePath' ? 'Browse for certificate' : 'Browse for private key'}
                            onClick={() => onBrowse(field)}>Browse…</button>}
                    </div>
                </div>)}
            </div>
            <p className="phone-muted">Choose a certificate and matching private key in PEM format. Use the same port for both addresses. Kubikles checks the files when you start and remembers their paths until you quit.</p>
        </>}
    </fieldset>;
}

export function StartInfo({ address, managed, bindAddress }: { address: string; managed: boolean; bindAddress?: string }) {
    const allInterfaces = managed ? /[a-z]/i.test(address) && !address.includes(':')
        : !!bindAddress && /^(0\.0\.0\.0|\[::\]):/.test(bindAddress);
    return <section className="space-y-3" aria-label="Start companion">
        <h3>Connect on a trusted network</h3>
        <p>Use the configured certificate for <strong className="select-text">{address}</strong>. Keep Kubikles open while you use your phone.</p>
        <p className="phone-muted">Paired phones can view and change resources using your desktop permissions. Only phones you invite can connect.</p>
        {allInterfaces && <p className="phone-warning">This address listens on every network interface on port {managed ? '8443' : bindAddress?.split(':').pop()}. Choose a LAN IP to limit access.</p>}
        {isWindowsPlatform() && <p className="phone-note"><LockClosedIcon />If Windows Firewall asks, allow Kubikles only on a trusted private network. Leave public networks unchecked.</p>}
    </section>;
}

function QR({ value, pairing = false }: { value: string; pairing?: boolean }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const [error, setError] = useState(false);
    useEffect(() => {
        let active = true;
        setError(false);
        if (canvas.current) {
            void QRCode.toCanvas(canvas.current, value, { scale: 8, margin: 4, errorCorrectionLevel: 'M' })
                .catch(() => { if (active) setError(true); });
        }
        return () => { active = false; };
    }, [value]);
    if (error) return <p role="alert">{pairing ? 'Copy the invitation URL to pair without the QR code.' : 'Type the HTTPS address on your phone.'}</p>;
    return <canvas className="phone-qr" ref={canvas} role="img"
        aria-label={pairing ? 'Pairing QR code' : 'QR code to open companion HTTPS page'} />;
}

export function ConnectionIdentity({ status }: {status: CompanionStatus}) {
    if (!status.enabled) return null;
    return <div className="phone-certificate">
        <span>Server certificate · SHA-256</span>
        <samp>{status.serverFingerprint || 'Unavailable'}</samp>
        {status.serverExpiresAt && <span>Expires {new Date(status.serverExpiresAt).toLocaleString()}</span>}
    </div>;
}

export function PhoneAccess({ status }: {status: CompanionStatus}) {
    return <div className="phone-rights">
        <strong>Desktop permissions</strong>
        <p>Paired phones can switch between available clusters, read logs and change resources where your desktop account has access.</p>
        {status.desktopContext && <p>Current desktop context · <strong>{status.desktopContext}</strong></p>}
    </div>;
}

export function VerifyAddress({ origin, setup, onInstall, status, checked, onCheck }: {
    origin: string; setup: boolean; onInstall: () => void; status: CompanionStatus; checked:boolean; onCheck:(checked:boolean) => void;
}) {
    const base = origin.replace(/\/+$/, '');
    const path = '/companion/';
    return <><section className="phone-scan" aria-label="Verify HTTPS">
        <QR value={base + path} />
        <div className="space-y-2">
            <h3>Check HTTPS on your phone</h3>
            <p>Scan this code or enter the address. This only checks the connection.</p>
            <code className="block select-text text-sm">{base}<wbr />{path}</code>
            <p className="phone-warning">If you see a certificate warning, stop here.</p>
            {setup && <button type="button" className="phone-link" onClick={onInstall}>Install the certificate</button>}
        </div>
    </section>
    <section className="phone-verify">
        <ConnectionIdentity status={status}/>
        <label><input type="checkbox" checked={checked} onChange={e => onCheck(e.target.checked)} disabled={!status.serverFingerprint}/>
            I verified the certificate fingerprint on my phone</label>
    </section></>;
}

export function InvitationPanel({ state, onCopy }: { state: LinkPhoneState; onCopy: () => void }) {
    const invitation = state.invitation;
    if (!invitation) return <section className="space-y-3" aria-label="Phone invitation">
        <h3>{state.invitationExpired ? 'This invitation expired' : 'Ready to pair your phone'}</h3>
        <p>{state.invitationExpired ? 'The old code no longer works. Create a fresh invitation when your phone is ready.' : 'Create a private, single-use QR code. Scan it on your phone within five minutes.'}</p>
        <ConnectionIdentity status={state.status}/>
        <PhoneAccess status={state.status}/>
        <p className="phone-muted">Anyone who uses the invitation can access your clusters with your permissions. Keep the code private.</p>
    </section>;
    const seconds = Math.max(0, Math.ceil((invitation.expiresAt - Date.now()) / 1_000));
    const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    return <section className="phone-scan phone-invitation" aria-label="Phone invitation">
        <QR value={invitation.url} pairing />
        <div className="space-y-2">
            <h3>Scan to pair</h3>
            <p>Single use · Keep the code private.</p>
            <div>
                <p role="status">Waiting for your phone…</p>
                <p className="phone-muted tabular-nums" role="timer">Expires in <strong>{clock}</strong></p>
            </div>
            <button type="button" disabled={!!state.pending} onClick={onCopy}>
                {state.invitationCopied ? <CheckIcon /> : <ClipboardIcon />}
                {state.invitationCopied ? 'Invitation copied' : 'Copy invitation URL'}
            </button>
            <ConnectionIdentity status={state.status}/>
            <PhoneAccess status={state.status}/>
        </div>
    </section>;
}

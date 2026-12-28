import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
    ArrowTopRightOnSquareIcon, CheckCircleIcon, DevicePhoneMobileIcon, ExclamationTriangleIcon, ShieldCheckIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { pairingCookieDays } from '../../companion/pairingExpiry';
import { BrowserOpenURL, ClipboardSetText, EventsOn } from 'wailsjs/runtime/runtime';
import {
    CancelCompanionInvitation, CreateCompanionInvitation, DisableCompanion, EnableCompanion, GetCompanionStatus,
    ListCompanionSessions, RevokeCompanionSession, GetCompanionSetupInfo,
    PrepareCompanionTrust, ExportCompanionTrust, ResetCompanionTrust, SelectCompanionTLSFile,
} from 'wailsjs/go/app/App';
import { LinkPhoneController, connectionIdentity, type CompanionConfig, type CompanionSession, type LinkPhoneState, type TLSFileField } from './linkPhoneController';
import { CertificateFields, ConnectionIdentity, PhoneAccess, InvitationPanel, StartInfo, TrustIdentity, TrustInstallationInstructions, VerifyAddress } from './PhoneSetup';
import './LinkPhoneDialog.css';

export { TrustInstallationInstructions } from './PhoneSetup';

const desktopAPI = {
    getStatus: () => GetCompanionStatus(),
    enable: (config: CompanionConfig) => EnableCompanion(config),
    disable: () => DisableCompanion(),
    createInvitation: () => CreateCompanionInvitation(),
    cancelInvitation: (id: string) => CancelCompanionInvitation(id),
    listSessions: () => ListCompanionSessions(),
    revokeSession: (id: string) => RevokeCompanionSession(id),
    getSetupInfo: () => GetCompanionSetupInfo(),
    prepareTrust: (host: string) => PrepareCompanionTrust(host),
    exportTrust: (format: 'cer' | 'mobileconfig') => ExportCompanionTrust(format),
    resetTrust: () => ResetCompanionTrust(),
    selectTLSFile: (field: TLSFileField) => SelectCompanionTLSFile(field),
};

const initialConfig: CompanionConfig = {
    bindAddress: '0.0.0.0:8443', advertisedOrigin: '', certificatePath: '', privateKeyPath: '',
    certificateMode: 'managed',
};

const progress = {
    setup: 'Checking setup…', prepare: 'Preparing certificate…', reset: 'Removing certificate…',
    enable: 'Starting companion…', disable: 'Stopping companion…', export: 'Saving certificate…',
    invitation: 'Creating invitation…', revoke: 'Revoking access…', preview: 'Opening preview…',
    cancel: 'Cancelling invitation…', browse: 'Choosing a file…',
};

export function CompanionError({ message }: { message: string }) {
    const marker = message.indexOf('Details: ');
    const guidance = marker < 0 ? message : message.slice(0, marker).trim();
    const details = marker < 0 ? '' : message.slice(marker + 'Details: '.length);
    const [summary, ...steps] = guidance.split(/\n\s*\n/);
    return <div className="phone-error" role="alert">
        <p className="font-medium">{summary}</p>
        {steps.map((step, index) => <p key={index}>{step}</p>)}
        {details && <div className="border-t border-border pt-2">
            <p className="text-xs font-medium">Technical details</p>
            <pre className="mt-1 select-text whitespace-pre-wrap text-xs">{details}</pre>
        </div>}
    </div>;
}

function sessionName(session: CompanionSession) {
    return [session.label || 'Phone', session.browser].filter(Boolean).join(' · ');
}

function PairingReminder({ session }: { session: CompanionSession }) {
    const days = pairingCookieDays(session.cookieExpiresAt);
    if (days === undefined) return null;
    return <p role="status" className="phone-warning mt-1 text-xs">{days === 0
        ? 'The browser sign-in may have expired. Open Companion on this phone and pair again if asked.'
        : `Open Companion on this phone within ${days} ${days === 1 ? 'day' : 'days'} to renew its browser sign-in.`}</p>;
}

function Overview({ state, onManage, onPreview, onRevoke }: {
    state: LinkPhoneState;
    onManage: () => void;
    onPreview: () => void;
    onRevoke: (session: CompanionSession) => void;
}) {
    const advanced = state.status.enabled && state.status.managedCertificate !== undefined ? !state.status.managedCertificate : state.configuredConfig?.certificateMode === 'advanced';
    const address = state.status.advertisedOrigin || state.configuredConfig?.advertisedOrigin || state.trust?.leafHost;
    const busy = !!state.pending;
    return <div className="space-y-4">
        {!state.status.enabled && <div>
            <h3>{state.sessions.length ? 'Reconnect paired phones' : address ? 'Connect your phone again' : 'Use Kubikles on your phone'}</h3>
            <p className="phone-muted">{state.sessions.length
                ? 'Start Companion on the same trusted network and reopen it on your phone. Saved pairings work with the same address and certificate.'
                : address
                ? 'Start the companion and scan a new invitation. Phones that already trust this certificate can skip installation.'
                : 'Browse resources, check logs and run supported actions from your phone browser. Keep Kubikles open on the same trusted network.'}</p>
        </div>}
        <div className="phone-summary">
            <ShieldCheckIcon className="phone-accent" />
            <div className="min-w-0 flex-1">
                <strong>{advanced ? 'Configured certificate' : address ? 'Saved certificate' : 'Set up a secure connection'}</strong>
                <p className="phone-muted select-text">{address || state.setup?.managedError || 'Choose Pair phone to create a certificate and connect.'}</p>
            </div>
            <button type="button" onClick={onManage} disabled={busy}>Manage certificate</button>
        </div>
        {state.status.enabled && <>
            <div className="phone-listening"><strong>{state.status.connected ? 'Browser connected' : 'Idle · No browser connected'}</strong>
                <span>Listening on {state.status.bindAddress}</span></div>
            <div className="phone-overview-identity">
                <ConnectionIdentity status={state.status}/>
                <PhoneAccess status={state.status}/>
            </div>
        </>}
        {(state.status.enabled || state.sessions.length > 0) &&
            <section aria-label="Paired phones" className="space-y-2">
                <h3>Paired phones</h3>
                {!state.sessions.length ? <p className="phone-muted">No phones are paired. Create an invitation to connect one.</p> :
                    <ul className="divide-y divide-border">{state.sessions.map(session => <li key={session.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <div className="min-w-0"><strong>{sessionName(session)}</strong>
                            <p className="phone-muted text-xs">Paired {new Date(session.pairedAt).toLocaleString()}</p>
                            <p className="phone-muted text-xs">Last seen {new Date(session.lastSeen).toLocaleString()}</p>
                            {session.cookieExpiresAt && <p className="phone-muted text-xs">Browser sign-in expires {new Date(session.cookieExpiresAt).toLocaleString()}</p>}
                            <PairingReminder session={session} />
                        </div>
                        <button type="button" className="phone-danger" disabled={busy} aria-label={`Revoke ${sessionName(session)}`}
                            onClick={() => onRevoke(session)}>Revoke</button>
                    </li>)}</ul>}
            </section>}
        {state.status.enabled &&
            <details className="phone-details" aria-label="Mobile preview">
                <summary>Mobile preview</summary>
                <div className="space-y-2">
                    <p>Preview uses live clusters. Your actions change real resources. Your desktop browser must trust the Companion certificate.</p>
                    <button type="button" disabled={busy} onClick={onPreview}><ArrowTopRightOnSquareIcon />Open mobile preview</button>
                </div>
            </details>}
    </div>;
}

// Native events track the listener and live browser streams without polling.
export function LinkPhoneControl() {
    const [open, setOpen] = useState(false);
    const [listener, setListener] = useState<'unknown' | 'off' | 'idle' | 'connected'>('unknown');
    const [reminder, setReminder] = useState(false);
    useEffect(() => {
        if (open || listener === 'unknown') return;
        let active = true;
        const check = async () => {
            try {
                const sessions = await desktopAPI.listSessions();
                if (active) setReminder(sessions.some((session: CompanionSession) => pairingCookieDays(session.cookieExpiresAt) !== undefined));
            } catch { /* The dialog reports native storage errors. */ }
        };
        void check();
        const timer = window.setInterval(check, 24 * 60 * 60 * 1000);
        return () => { active = false; window.clearInterval(timer); };
    }, [open, listener]);
    useEffect(() => {
        let latest = 0;
        const refresh = async () => {
            const request = ++latest;
            try {
                const status = await desktopAPI.getStatus();
                if (request === latest) setListener(!status.enabled ? 'off' : status.connected ? 'connected' : 'idle');
            } catch {
                if (request === latest) setListener('unknown');
            }
        };
        const unsubscribe = EventsOn('companion:status-changed', refresh);
        void refresh();
        return () => { ++latest; unsubscribe?.(); };
    }, []);
    const running = listener === 'idle' || listener === 'connected';
    const listenerStatus = {
        unknown: 'Companion status unavailable',
        off: 'Companion is stopped',
        idle: 'Companion is running. No browser connected',
        connected: 'Companion browser connected',
    }[listener];
    const status = listenerStatus + (reminder ? '. A phone may need to renew its browser sign-in.' : '');
    return <>
        <button type="button" className="inline-flex h-7 items-center gap-1 rounded border border-border px-1.5 text-xs font-medium text-gray-200 hover:bg-surface-hover focus-visible:outline-primary"
            aria-haspopup="dialog" aria-label="Link phone" aria-describedby="phone-listener-status"
            title={status} onClick={() => setOpen(true)}>
            {reminder ? <ExclamationTriangleIcon className="h-4 w-4 text-warning" /> : !running && <DevicePhoneMobileIcon className="h-4 w-4" />}
            Link phone
            {running && <span className="phone-on rounded border border-success px-1 text-[10px] font-semibold uppercase"
                data-connected={listener === 'connected'} aria-hidden="true">On</span>}
        </button>
        <span className="sr-only" id="phone-listener-status" role="status">{status}</span>
        <LinkPhoneDialog open={open} onClose={() => setOpen(false)} />
    </>;
}

type Confirmation = 'stop' | 'remove' | CompanionSession;

export default function LinkPhoneDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const controller = useMemo(() => new LinkPhoneController(desktopAPI, { writeText: ClipboardSetText }, undefined, BrowserOpenURL), []);
    const [state, setState] = useState<LinkPhoneState>(() => controller.snapshot());
    const [config, setConfig] = useState<CompanionConfig>(initialConfig);
    const [editedHost, setHost] = useState<string>();
    const [confirmation, setConfirmation] = useState<Confirmation>();
    const dialog = useRef<HTMLDialogElement>(null);
    const title = useRef<HTMLHeadingElement>(null);
    const body = useRef<HTMLDivElement>(null);
    const busy = !!state.pending;
    const host = editedHost ?? state.trust?.leafHost ?? '';
    const managed = config.certificateMode !== 'advanced';
    const configuredManaged = state.status.enabled && state.status.managedCertificate !== undefined
        ? state.status.managedCertificate : state.configuredConfig?.certificateMode !== 'advanced';
    const [verified,setVerified] = useState('');
    const identity = connectionIdentity(state.status);
    const checked = !!identity && identity === verified;
    const expired = !!state.status.serverExpiresAt && Date.parse(state.status.serverExpiresAt) <= Date.now();
    useEffect(() => { setVerified(''); }, [open, state.wizard, identity]);
    const running = state.status.enabled;
    const pairing = state.wizard === 'pairing';
    const editing = state.wizard === 'certificate';
    const activeInvitation = !!state.invitation;
    const error = state.error || state.statusError;

    useEffect(() => controller.subscribe(setState), [controller]);
    useEffect(() => {
        const element = dialog.current;
        if (!open || !element) return;
        const opener = document.activeElement;
        // Windows display scaling changes the viewport. Kubikles zoom changes
        // the body's layout size without changing CSS media queries.
        const resize = new ResizeObserver(([{ contentRect: { width, height } }]) => {
            element.toggleAttribute('data-short', height <= 480);
            element.toggleAttribute('data-narrow', width <= 560);
            element.style.setProperty('--phone-window-height', height + 'px');
        });
        resize.observe(document.body);
        element.showModal();
        controller.open();
        return () => {
            resize.disconnect();
            controller.close();
            element.close();
            // React may detach the dialog before the browser restores focus.
            if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
        };
    }, [controller, open]);

    useEffect(() => {
        if (!open) {
            setConfirmation(undefined);
            return;
        }
        if (body.current) body.current.scrollTop = 0;
        title.current?.focus({ preventScroll: true });
    }, [open, state.wizard, state.wizardComplete, state.stage, running, activeInvitation, confirmation]);

    useEffect(() => {
        if (error && body.current) body.current.scrollTop = 0;
    }, [error]);

    useEffect(() => {
        if (!open || !activeInvitation) return;
        const timer = window.setInterval(() => setState(controller.snapshot()), 1_000);
        return () => window.clearInterval(timer);
    }, [controller, open, activeInvitation]);

    if (!open) return null;

    const leave = async () => {
        if (busy) return;
        if (confirmation) {
            setConfirmation(undefined);
        } else if (state.wizard) {
            if (!activeInvitation || await controller.cancelInvitation()) controller.returnToOverview();
        } else {
            onClose();
        }
    };
    const start = (wizard: 'pairing' | 'certificate', continuePairing = false) => {
        setConfig(state.configuredConfig ?? initialConfig);
        setHost(undefined);
        controller.startWizard(wizard, continuePairing);
    };
    const applyCertificate = () => {
        if (!managed) controller.configureCertificate(config);
        else if (state.setup?.managedAvailable && host.trim()) void controller.prepareTrust(host.trim());
    };
    const backToCheck = async () => {
        if (!activeInvitation || await controller.cancelInvitation()) { setVerified(''); controller.setStage('https'); }
    };

    let heading = editing && !state.continuePairing ? 'Manage certificate' : state.wizard ? 'Pair phone' : 'Link phone';
    let step: string | undefined;
    let content: ReactNode;
    let actions: ReactNode;
    const done = <button type="button" className={editing ? undefined : 'phone-primary'} onClick={() => void leave()}>Done</button>;
    const setup = configuredManaged && !!state.trust;

    if (confirmation) {
        const stop = confirmation === 'stop';
        const remove = confirmation === 'remove';
        heading = stop ? 'Stop companion?' : remove ? 'Remove saved certificate?' : 'Revoke phone access?';
        content = <div className="space-y-2">
            {stop ? <p>All connected phones will be signed out and invitations will stop working. Your certificate stays saved.</p>
                : remove ? <p>This removes the saved root and its private key from this computer. Remove the old root on each phone before installing a new one. You can change the address without removing the root.</p>
                    : <><p><strong>{sessionName(confirmation)}</strong> will lose access immediately. Other sessions stay connected.</p>
                        <p className="phone-muted">Paired {new Date(confirmation.pairedAt).toLocaleString()} · Last seen {new Date(confirmation.lastSeen).toLocaleString()}</p></>}
        </div>;
        actions = <>
            <button type="button" onClick={() => setConfirmation(undefined)}>Cancel</button>
            <button type="button" className="phone-destructive" onClick={() => {
                setConfirmation(undefined);
                if (stop) void controller.disable();
                else if (remove) { setHost(undefined); void controller.resetTrust(); }
                else void controller.revokeSession(confirmation.id);
            }}>{stop ? 'Stop and sign out' : remove ? 'Remove certificate' : 'Revoke access'}</button>
        </>;
    } else if (!state.wizard) {
        content = <Overview state={state} onManage={() => start('certificate')} onPreview={() => void controller.openMobilePreview()} onRevoke={setConfirmation} />;
        actions = <>
            {running && <button type="button" className="phone-link phone-danger mr-auto" onClick={() => setConfirmation('stop')}>Stop companion</button>}
            <button type="button" className={!running && state.sessions.length ? undefined : 'phone-primary'} onClick={() => start('pairing')}>Pair phone</button>
            {!running && state.sessions.length > 0 && (state.configuredConfig || state.trust?.leafHost) &&
                <button type="button" className="phone-primary" onClick={() => void controller.startConfiguredCompanion()}>Resume companion</button>}
        </>;
    } else if (editing && !state.wizardComplete) {
        if (running) {
            content = <div className="space-y-3">
                {setup && state.trust && <>
                    <h3>Current certificate</h3>
                    <TrustIdentity trust={state.trust} />
                    <p className="phone-muted">Save the public certificate or profile without disconnecting any phones. The private key stays on this computer.</p>
                    <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={busy} onClick={() => void controller.exportTrust('cer')}>Save certificate (.cer)</button>
                        <button type="button" disabled={busy} onClick={() => void controller.exportTrust('mobileconfig')}>Save iPhone profile</button>
                    </div>
                </>}
                <p>Stop companion before changing its address or certificate. This signs out paired phones and cancels unused invitations.</p>
            </div>;
            actions = <>
                <button type="button" onClick={() => void leave()}>Back</button>
                <button type="button" className="phone-destructive" onClick={() => void controller.disable()}>Stop companion and continue</button>
            </>;
        } else {
            content = <form id="phone-certificate" onSubmit={event => { event.preventDefault(); applyCertificate(); }}>
                <CertificateFields state={state} host={host} onHost={setHost} config={config} onConfig={setConfig}
                    onBrowse={async field => {
                        const path = await controller.selectTLSFile(field);
                        if (path) setConfig(current => ({ ...current, [field]: path }));
                    }}
                    onRefresh={() => void controller.refreshSetup()} onRemove={() => setConfirmation('remove')} />
            </form>;
            // A reused Cancel button could become a submitter during the same click.
            actions = <button key="apply-certificate" type="submit" form="phone-certificate" className="phone-primary"
                disabled={managed && (!state.setup?.managedAvailable || !host.trim())}>
                {!managed ? 'Set certificate' : !state.trust ? 'Generate certificate' : host.trim() === state.trust.leafHost ? 'Use saved certificate' : 'Update address'}
            </button>;
        }
    } else if (editing) {
        content = <section className="space-y-3" aria-label="Certificate complete">
            <h3>{!configuredManaged ? 'Certificate configured' : state.savedAddressChanged ? 'Certificate ready' : 'Certificate generated'}</h3>
            <p>{state.configuredConfig?.advertisedOrigin || host}</p>
            {setup && state.trust && <TrustIdentity trust={state.trust} />}
            <p className="phone-muted">{state.savedAddressChanged ? 'Your trusted root is unchanged.' : 'Pair phone will guide you through the next steps.'}</p>
        </section>;
        actions = <>{done}<button type="button" className="phone-primary" onClick={() => start('pairing')}>Pair phone</button></>;
    } else if (pairing && state.wizardComplete) {
        content = <section className="space-y-2" aria-label="Pairing complete" role="status">
            <CheckCircleIcon className="h-9 w-9 text-success" />
            <h3>Phone paired successfully</h3>
            <p>{state.pairedSession ? sessionName(state.pairedSession) : 'Your phone'} is connected. After a restart, choose Resume companion in Link phone. Revoke access here or log out on the phone to end the pairing.</p>
        </section>;
        actions = done;
    } else if (!running) {
        step = 'Step 1 of 3';
        content = <StartInfo address={state.configuredConfig?.advertisedOrigin || state.trust?.leafHost || ''} managed={configuredManaged}
            bindAddress={state.configuredConfig?.bindAddress} />;
        actions = <>
            <button type="button" className="phone-link mr-auto" onClick={() => start('certificate', true)}>Change address</button>
            <button type="button" className="phone-primary" onClick={() => void controller.startConfiguredCompanion()}>Start companion</button>
        </>;
    } else if (state.stage === 'trust' && setup) {
        step = 'Step 2 of 3';
        content = <TrustInstallationInstructions trust={state.trust} busy={busy} onSave={format => void controller.exportTrust(format)} />;
        actions = <button type="button" className="phone-primary" onClick={() => controller.setStage('https')}>Check HTTPS</button>;
    } else if (state.stage !== 'pair' || !checked || expired) {
        step = 'Step 2 of 3';
        content = <><VerifyAddress origin={state.status.advertisedOrigin} status={state.status}
            checked={checked} onCheck={value => setVerified(value ? identity : '')}
            setup={setup} onInstall={() => {setVerified(''); controller.setStage('trust');}} />
            {(!identity || expired) && <p role="alert" className="phone-warning">The server certificate is unavailable or expired. Check the certificate before pairing.</p>}</>;
        actions = <button type="button" disabled={!checked || expired || !!state.statusError} className="phone-primary" onClick={() => controller.setStage('pair')}>It opened without a warning</button>;
    } else {
        step = 'Step 3 of 3';
        content = <InvitationPanel state={state} onCopy={() => void controller.copyInvitation()} />;
        actions = <>
            <button type="button" className="phone-link mr-auto" onClick={() => void backToCheck()}>Back to HTTPS check</button>
            <button type="button" disabled={!checked || !!state.statusError} className={activeInvitation ? undefined : 'phone-primary'} onClick={() => void controller.createInvitation()}>
                {activeInvitation || state.invitationExpired ? 'New invitation' : 'Create invitation'}
            </button>
        </>;
    }

    return <dialog ref={dialog} className="link-phone" aria-labelledby="link-phone-title"
        onCancel={event => { event.preventDefault(); void leave(); }}
        onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}>
        <div className="phone-shell">
            <header>
                <DevicePhoneMobileIcon className="phone-accent h-5 w-5 shrink-0" />
                <h2 id="link-phone-title" ref={title} tabIndex={-1} className="outline-none">{heading}</h2>
                {step && <span className="phone-muted text-xs">{step}</span>}
                {!state.wizard && !confirmation && <span className="phone-state" data-running={running}>{running ? 'Running' : 'Stopped'}</span>}
                <button type="button" className="phone-close ml-auto" disabled={busy}
                    aria-label={state.wizard && !state.wizardComplete && !confirmation ? 'Cancel' : 'Close'} onClick={() => void leave()}><XMarkIcon /></button>
            </header>
            <div className="phone-body" ref={body}>
                {error && <CompanionError message={error} />}
                {content}
            </div>
            <fieldset className="phone-actions" disabled={busy}>
                {state.pending ? <p className="phone-muted mr-auto" role="status">{progress[state.pending]}</p> : actions}
            </fieldset>
        </div>
    </dialog>;
}

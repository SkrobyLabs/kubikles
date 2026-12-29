export type TLSFileField = 'certificatePath' | 'privateKeyPath';

export interface CompanionConfig {
    bindAddress: string;
    advertisedOrigin: string;
    certificatePath: string;
    privateKeyPath: string;
    certificateMode?: 'managed' | 'advanced' | '';
}

export interface CompanionTrustMetadata {
    label: string;
    fingerprint: string;
    expiresAt: string | Date;
    leafHost?: string;
    leafExpires?: string | Date;
}

export interface CompanionSetupInfo {
    managedAvailable: boolean;
    managedError?: string;
    addresses: { interface: string; address: string; label: string }[];
    trust: CompanionTrustMetadata;
}

export interface CompanionStatus {
    serverFingerprint?: string;
    serverExpiresAt?: string;
    desktopContext?: string;
    managedCertificate?: boolean;
    enabled: boolean;
    connected?: boolean;
    bindAddress: string;
    advertisedOrigin: string;
}

export function connectionIdentity(status: CompanionStatus) {
    return status.enabled && status.serverFingerprint && status.advertisedOrigin
        ? [status.advertisedOrigin,status.serverFingerprint].join(' ') : '';
}

export interface CompanionInvitation {
    id?: string;
    url: string;
    expiresAt: string | Date;
}

export interface CompanionSession {
    id: string;
    label: string;
    browser: string;
    pairedAt: string | Date;
    lastSeen: string | Date;
    cookieExpiresAt?: string | Date;
}

export interface CompanionAPI {
    getStatus(): Promise<CompanionStatus>;
    enable(config: CompanionConfig): Promise<void>;
    disable(): Promise<void>;
    createInvitation(): Promise<CompanionInvitation>;
    cancelInvitation?(id: string): Promise<void>;
    listSessions(): Promise<CompanionSession[]>;
    revokeSession(id: string): Promise<void>;
    getSetupInfo?(): Promise<CompanionSetupInfo>;
    prepareTrust?(host: string): Promise<CompanionTrustMetadata>;
    selectTLSFile?(field: TLSFileField): Promise<string>;
    exportTrust?(format: 'cer' | 'mobileconfig'): Promise<void>;
    resetTrust?(): Promise<void>;
}

export interface ClipboardWriter {
    writeText(text: string): Promise<void | boolean>;
}

export interface LinkPhoneState {
    open: boolean;
    wizard?: 'certificate' | 'pairing';
    wizardComplete?: boolean;
    savedAddressChanged?: boolean;
    continuePairing?: boolean;
    configuredConfig?: CompanionConfig;
    status: CompanionStatus;
    sessions: CompanionSession[];
    setup?: CompanionSetupInfo;
    trust?: CompanionTrustMetadata;
    stage?: 'address' | 'trust' | 'https' | 'pair';
    invitation?: { id?: string; url: string; expiresAt: number };
    invitationExpired?: boolean;
    invitationCopied?: boolean;
    pairedSession?: CompanionSession;
    statusError?: string;
    pending?: 'enable' | 'disable' | 'invitation' | 'preview' | 'revoke' | 'setup' | 'prepare' | 'export' | 'reset' | 'cancel' | 'browse';
    error?: string;
}

type Timer = ReturnType<typeof setInterval>;

// LinkPhoneController keeps pairing material out of storage and centralizes
// lifecycle guards so a late request cannot repopulate a closed dialog.
export class LinkPhoneController {
    private state: LinkPhoneState = { open: false, status: { enabled: false, bindAddress: '', advertisedOrigin: '' }, sessions: [] };
    private listeners = new Set<(state: LinkPhoneState) => void>();
    private generation = 0;
    private pollTimer?: Timer;
    private pollSequence = 0;
    private polling?: number;
    private setupSequence = 0;
    private pairingBaseline?: Set<string>;

    constructor(
        private api: CompanionAPI,
        private clipboard: ClipboardWriter,
        private now = () => Date.now(),
        private openURL?: (url: string) => void | Promise<void>,
    ) {}

    subscribe(listener: (state: LinkPhoneState) => void) {
        this.listeners.add(listener);
        listener(this.snapshot());
        return () => { this.listeners.delete(listener); };
    }

    snapshot(): LinkPhoneState {
        this.expireInvitation();
        return { ...this.state, sessions: [...this.state.sessions], invitation: this.state.invitation && { ...this.state.invitation } };
    }

    open() {
        if (this.state.open) return;
        this.generation++;
        this.state.open = true;
        this.notify();
        void this.refresh();
        void this.refreshSetup();
        this.pollTimer = setInterval(() => void this.refresh(), 2_000);
    }

    close() {
        this.generation++;
        this.state.open = false;
        this.polling = undefined;
        this.state.pending = undefined;
        this.state.continuePairing = false;
        this.state.pairedSession = undefined;
        this.state.wizardComplete = false;
        this.state.statusError = undefined;
        this.discard(this.state.invitation);
        this.state.wizard = undefined;
        this.state.error = undefined;
        this.pairingBaseline = undefined;
        this.clearInvitation();
        if (this.pollTimer) clearInterval(this.pollTimer);
        this.pollTimer = undefined;
        this.notify();
    }

    async refresh(force = false) {
        if (!this.state.open || (!force && this.polling)) return;
        const request = ++this.pollSequence;
        this.polling = request;
        const generation = this.generation;
        try {
            const [status, sessions] = await Promise.all([this.api.getStatus(), this.api.listSessions()]);
            if (!this.state.open || generation !== this.generation || request !== this.pollSequence) return;
            this.state.statusError = undefined;
            if (this.state.wizard === 'pairing' && this.state.status.enabled &&
                connectionIdentity(this.state.status) !== connectionIdentity(status)) {
                this.discard(this.state.invitation);
                this.clearInvitation();
                this.pairingBaseline = undefined;
                this.state.stage = 'https';
                this.state.error = 'The address or server certificate changed. Check the connection again.';
            }
            this.state.status = status;
            this.state.sessions = sessions;
            if (!status.enabled) {
                this.clearInvitation();
                this.pairingBaseline = undefined;
            } else if (this.state.wizard === 'pairing' && this.pairingBaseline) {
                const baseline = this.pairingBaseline;
                const paired = sessions.find(session => !baseline.has(session.id));
                if (paired) {
                    this.state.pairedSession = paired;
                    this.state.wizardComplete = true;
                    this.state.continuePairing = false;
                    this.pairingBaseline = undefined;
                    this.clearInvitation();
                    this.state.error = undefined;
                }
            }
            this.notify();
        } catch (error) {
            if (this.state.open && generation === this.generation && request === this.pollSequence) {
                this.state.statusError = error instanceof Error ? error.message : 'Unable to check companion status.';
                this.notify();
            }
        } finally {
            if (this.polling === request) this.polling = undefined;
        }
    }

    async refreshSetup() {
        if (!this.state.open || !this.api.getSetupInfo) return;
        const generation = this.generation;
        const request = ++this.setupSequence;
        try {
            const setup = await this.api.getSetupInfo();
            if (this.state.open && generation === this.generation && request === this.setupSequence) {
                this.state.setup = setup;
                this.state.trust = setup.trust?.fingerprint ? setup.trust : undefined;
                this.state.stage ??= 'address';
                this.notify();
            }
        } catch (error) { if (this.state.open && generation === this.generation && request === this.setupSequence) this.setError(error); }
    }

    startWizard(wizard: 'certificate' | 'pairing', continuePairing = false) {
        if (this.state.pending) return;
        this.state.error = undefined;
        this.state.wizardComplete = false;
        this.state.pairedSession = undefined;
        this.state.savedAddressChanged = false;
        this.state.continuePairing = continuePairing;
        this.pairingBaseline = undefined;
        this.clearInvitation();
        if (wizard === 'pairing' && !this.state.configuredConfig && !this.state.status.enabled && !this.state.trust?.leafHost) {
            this.state.continuePairing = true;
            wizard = 'certificate';
        }
        this.state.wizard = wizard;
        this.state.stage = wizard === 'certificate' ? 'address' : 'https';
        this.notify();
    }

    async selectTLSFile(field: TLSFileField): Promise<string | undefined> {
        if (!this.state.open || this.state.pending || this.state.status.enabled ||
            this.state.wizard !== 'certificate' || !this.api.selectTLSFile) return;
        const generation = this.generation;
        this.state.pending = 'browse';
        this.state.error = undefined;
        this.notify();
        try {
            const path = await this.api.selectTLSFile(field);
            if (path && this.state.open && generation === this.generation) return path;
        } catch (error) {
            if (this.state.open && generation === this.generation) this.setError(error);
        } finally {
            if (generation === this.generation) {
                this.state.pending = undefined;
                this.notify();
            }
        }
    }

    configureCertificate(config: CompanionConfig) {
        if (this.state.pending || this.state.status.enabled || this.state.wizard !== 'certificate') return;
        const configured = { ...config, certificateMode: 'advanced' as const };
        for (const field of ['bindAddress', 'advertisedOrigin', 'certificatePath', 'privateKeyPath'] as const) {
            configured[field] = configured[field].trim();
        }
        configured.bindAddress ||= '0.0.0.0:8443';
        const bind = /^(?:\[[^\]]+\]|[^\s:/?#@]+):([1-9]\d{0,4})$/.exec(configured.bindAddress);
        if (!bind || Number(bind[1]) > 65535) {
            this.setError('Enter the address and port to listen on, for example 192.168.1.20:8443.');
            return;
        }
        let origin: URL;
        try {
            origin = new URL(configured.advertisedOrigin);
            if (!/^https:\/\//i.test(configured.advertisedOrigin) || origin.protocol !== 'https:' ||
                origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash ||
                ['0.0.0.0', '[::]'].includes(origin.hostname)) throw new Error();
        } catch {
            this.setError('Enter the HTTPS address your phone can open, for example https://phone.example:8443. Leave off paths and credentials.');
            return;
        }
        if ((origin.port || '443') !== bind[1]) {
            this.setError('Use port ' + bind[1] + ' in the HTTPS address or change the bind port to match.');
            return;
        }
        if (!configured.certificatePath || !configured.privateKeyPath) {
            this.setError('Choose both the certificate and its private key.');
            return;
        }
        configured.advertisedOrigin = origin.origin;
        this.state.configuredConfig = configured;
        this.state.error = undefined;
        this.state.stage = 'https';
        this.certificateReady();
        this.notify();
    }

    async startConfiguredCompanion() {
        const config = this.state.configuredConfig ?? (this.state.trust?.leafHost ? {
            bindAddress: '0.0.0.0:8443', advertisedOrigin: this.state.trust.leafHost,
            certificateMode: 'managed' as const, certificatePath: '', privateKeyPath: '',
        } : undefined);
        if (!config) {
            this.startWizard('certificate', true);
            return;
        }
        await this.enable(config);
    }

    private certificateReady() {
        if (this.state.wizard !== 'certificate') return;
        if (this.state.continuePairing) {
            this.state.wizard = 'pairing';
            this.state.continuePairing = false;
        } else {
            this.state.wizardComplete = true;
        }
    }

    private useManagedCertificate(trust: CompanionTrustMetadata) {
        this.state.savedAddressChanged = !!this.state.trust && this.state.trust.fingerprint === trust.fingerprint;
        this.state.trust = trust;
        this.state.configuredConfig = {
            bindAddress: '0.0.0.0:8443', advertisedOrigin: trust.leafHost || '',
            certificateMode: 'managed', certificatePath: '', privateKeyPath: '',
        };
        this.state.stage = this.state.savedAddressChanged ? 'https' : 'trust';
        this.certificateReady();
    }

    returnToOverview() {
        if (this.state.pending) return;
        this.state.wizard = undefined;
        this.state.wizardComplete = false;
        this.state.continuePairing = false;
        this.state.error = undefined;
        this.state.pairedSession = undefined;
        this.discard(this.state.invitation);
        this.pairingBaseline = undefined;
        this.clearInvitation();
        this.notify();
        void this.refresh();
        void this.refreshSetup();
    }

    setStage(stage: NonNullable<LinkPhoneState['stage']>) {
        if (this.state.pending) return;
        this.discard(this.state.invitation);
        this.clearInvitation();
        this.state.error = undefined;
        this.pairingBaseline = undefined;
        this.state.stage = stage;
        this.notify();
    }

    async prepareTrust(host: string) {
        if (this.state.pending || !this.api.prepareTrust) return;
        const generation = this.generation;
        ++this.setupSequence;
        this.state.pending = 'prepare'; this.state.error = undefined; this.notify();
        try {
            const trust = await this.api.prepareTrust(host);
            if (this.state.open && generation === this.generation) { this.useManagedCertificate(trust); }
        } catch (error) { if (this.state.open && generation === this.generation) this.setError(error); }
        finally { if (generation === this.generation) { this.state.pending = undefined; this.notify(); } }
    }

    async exportTrust(format: 'cer' | 'mobileconfig') {
        if (this.state.pending || !this.api.exportTrust) return;
        const generation = this.generation;
        this.state.pending = 'export'; this.state.error = undefined; this.notify();
        try { await this.api.exportTrust(format); }
        catch (error) { if (this.state.open && generation === this.generation) this.setError(error); }
        finally { if (generation === this.generation) { this.state.pending = undefined; this.notify(); } }
    }

    async resetTrust() {
        if (this.state.pending || this.state.status.enabled || !this.api.resetTrust) return;
        const generation = this.generation;
        ++this.setupSequence;
        this.clearInvitation();
        this.state.pending = 'reset';
        this.state.error = undefined;
        this.notify();
        try {
            await this.api.resetTrust();
            if (!this.state.open || generation !== this.generation) return;
            this.state.trust = undefined;
            if (this.state.configuredConfig?.certificateMode === 'managed') this.state.configuredConfig = undefined;
            this.state.stage = 'address';
            this.state.savedAddressChanged = false;
            this.state.wizardComplete = false;
            await this.refreshSetup();
        } catch (error) {
            if (this.state.open && generation === this.generation) this.setError(error);
        } finally {
            if (generation === this.generation) {
                this.state.pending = undefined;
                this.notify();
            }
        }
    }

    async enable(config: CompanionConfig) {
        if (this.state.pending) return;
        const generation = this.generation;
        this.state.pending = 'enable';
        this.state.error = undefined;
        this.notify();
        try {
            await this.api.enable({ ...config, bindAddress: config.bindAddress || '0.0.0.0:8443' });
            if (this.state.open && generation === this.generation) {
                this.clearInvitation();
                if (this.state.stage !== 'trust') this.state.stage = 'https';
                await this.refresh(true);
            }
        } catch (error) {
            if (this.state.open && generation === this.generation) this.setError(error);
        } finally {
            if (generation === this.generation) {
                this.state.pending = undefined;
                this.notify();
            }
        }
    }

    async disable() {
        if (this.state.pending) return;
        const generation = this.generation;
        this.clearInvitation();
        this.state.pending = 'disable';
        this.state.error = undefined;
        this.notify();
        try {
            await this.api.disable();
            if (this.state.open && generation === this.generation) {
                ++this.pollSequence;
                this.state.status = { enabled: false, bindAddress: '', advertisedOrigin: '' };
                this.state.sessions = [];
                this.state.stage = 'address';
            }
        } catch (error) {
            if (this.state.open && generation === this.generation) this.setError(error);
        } finally {
            if (generation === this.generation) {
                this.state.pending = undefined;
                this.notify();
            }
        }
    }

    async createInvitation() {
        if (this.state.pending) return;
        const generation = this.generation;
        this.discard(this.state.invitation);
        this.clearInvitation();
        this.pairingBaseline = undefined;
        const baseline = new Set(this.state.sessions.map(session => session.id));
        this.state.pending = 'invitation';
        this.state.error = undefined;
        this.notify();
        try {
            const checked = connectionIdentity(this.state.status);
            const invitation = await this.api.createInvitation();
            if (checked) {
                try {
                    const now = await this.api.getStatus();
                    if (checked !== connectionIdentity(now) || checked !== connectionIdentity(this.state.status) ||
                        new URL(invitation.url).origin !== new URL(now.advertisedOrigin).origin) {
                        throw new Error('Connection changed');
                    }
                } catch {
                    this.discard(invitation);
                    if (this.state.open && generation === this.generation) this.state.stage = 'https';
                    throw new Error('Unable to confirm the desktop identity. Check the connection again.');
                }
            }
            const expiresAt = new Date(invitation.expiresAt).getTime();
            if (!Number.isFinite(expiresAt)) {
                this.discard(invitation);
                throw new Error('The companion returned an invalid invitation expiry');
            }
            if (!this.state.open || generation !== this.generation) {
                this.discard(invitation);
            } else if (expiresAt > this.now()) {
                this.state.invitation = { id: invitation.id, url: invitation.url, expiresAt };
                this.pairingBaseline = baseline;
            } else {
                this.state.invitationExpired = true;
            }
        } catch (error) {
            if (this.state.open && generation === this.generation) this.setError(error);
        } finally {
            if (generation === this.generation) {
                this.state.pending = undefined;
                this.notify();
            }
        }
    }

    async copyInvitation() {
        this.expireInvitation();
        const invitation = this.state.invitation;
        if (!invitation) return;
        const generation = this.generation;
        let copied: boolean;
        try {
            copied = (await this.clipboard.writeText(invitation.url)) !== false;
        } catch {
            // Wails 3 rejects failed IPC calls. Keep transport details and the
            // invitation URL out of the recovery message.
            copied = false;
        }
        if (generation !== this.generation || this.state.invitation !== invitation) return;
        this.state.invitationCopied = copied;
        this.state.error = copied ? undefined : 'Could not copy the invitation. Scan the code or try again.';
        this.notify();
    }

    async openMobilePreview() {
        if (!this.state.open || !this.state.status.enabled || this.state.pending || !this.openURL) return;
        const generation = this.generation;
        const origin = this.state.status.advertisedOrigin;
        this.discard(this.state.invitation);
        this.clearInvitation();
        this.pairingBaseline = undefined;
        this.state.pending = 'preview';
        this.state.error = undefined;
        this.notify();
        let invitation: CompanionInvitation | undefined;
        try {
            invitation = await this.api.createInvitation();
            if (!this.state.open || generation !== this.generation || !this.state.status.enabled) return;
            const expiresAt = new Date(invitation.expiresAt).getTime();
            if (!Number.isFinite(expiresAt) || expiresAt <= this.now()) {
                throw new Error('The preview invitation expired or was invalid. Open mobile preview again.');
            }
            const url = new URL(invitation.url);
            if (url.protocol !== 'https:' || url.origin !== new URL(origin).origin || url.username || url.password ||
                !/^#pair=[A-Za-z0-9_-]{16,512}$/.test(url.hash)) {
                throw new Error('The companion returned an invalid preview invitation.');
            }
            url.pathname = '/companion/preview/';
            url.search = '';
            await this.openURL(url.href);
            invitation = undefined; // The browser is now responsible for redeeming it.
        } catch (error) {
            if (this.state.open && generation === this.generation) this.setError(error);
        } finally {
            this.discard(invitation);
            if (generation === this.generation) {
                this.state.pending = undefined;
                this.notify();
            }
        }
    }

    async revokeSession(id: string) {
        if (this.state.pending) return;
        const generation = this.generation;
        this.state.pending = 'revoke';
        this.state.error = undefined;
        this.notify();
        try {
            await this.api.revokeSession(id);
            if (this.state.open && generation === this.generation) {
                ++this.pollSequence;
                this.state.sessions = this.state.sessions.filter(session => session.id !== id);
            }
        } catch (error) {
            if (this.state.open && generation === this.generation) this.setError(error);
        } finally {
            if (generation === this.generation) {
                this.state.pending = undefined;
                this.notify();
            }
        }
    }

    // Back and Cancel wait for acknowledgement. Abrupt unmounts and late
    // responses also discard by ID, so they cannot invalidate a newer code.
    async cancelInvitation(): Promise<boolean> {
        if (this.state.pending) return false;
        const invitation = this.state.invitation;
        if (!invitation?.id || !this.api.cancelInvitation) return true;
        const generation = this.generation;
        this.state.pending = 'cancel';
        this.state.error = undefined;
        this.notify();
        try {
            await this.api.cancelInvitation(invitation.id);
            if (!this.state.open || generation !== this.generation) return false;
            this.clearInvitation();
            this.pairingBaseline = undefined;
            return true;
        } catch (error) {
            if (generation === this.generation) this.setError(error);
            return false;
        } finally {
            if (generation === this.generation) {
                this.state.pending = undefined;
                this.notify();
            }
        }
    }

    private discard(invitation?: { id?: string }) {
        if (invitation?.id) void this.api.cancelInvitation?.(invitation.id).catch(() => {});
    }

    expireInvitation() {
        if (this.state.invitation && this.state.invitation.expiresAt <= this.now()) {
            this.clearInvitation();
            this.state.invitationExpired = true;
            this.state.error = undefined;
        }
    }

    private clearInvitation() {
        this.state.invitation = undefined;
        this.state.invitationExpired = false;
        this.state.invitationCopied = false;
    }

    private setError(error: unknown) {
        const message = error instanceof Error ? error.message : typeof error === 'string' ? error :
            error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : '';
        this.state.error = message.trim() || 'The companion request failed';
        this.notify();
    }

    private notify() {
        const state = this.snapshot();
        this.listeners.forEach(listener => listener(state));
    }
}

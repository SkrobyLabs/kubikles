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
    enabled: boolean;
    bindAddress: string;
    advertisedOrigin: string;
}

export interface CompanionInvitation {
    url: string;
    expiresAt: string | Date;
}

export interface CompanionSession {
    id: string;
    label: string;
    browser: string;
    pairedAt: string | Date;
    lastSeen: string | Date;
}

export interface CompanionAPI {
    getStatus(): Promise<CompanionStatus>;
    enable(config: CompanionConfig): Promise<void>;
    disable(): Promise<void>;
    createInvitation(): Promise<CompanionInvitation>;
    listSessions(): Promise<CompanionSession[]>;
    revokeSession(id: string): Promise<void>;
    getSetupInfo?(): Promise<CompanionSetupInfo>;
    prepareTrust?(host: string): Promise<CompanionTrustMetadata>;
    exportTrust?(format: 'cer' | 'mobileconfig'): Promise<void>;
    resetTrust?(): Promise<void>;
}

export interface ClipboardWriter {
    writeText(text: string): Promise<void>;
}

export interface LinkPhoneState {
    open: boolean;
    wizard?: 'certificate' | 'pairing';
    wizardComplete?: boolean;
    replacingTrust?: boolean;
    continuePairing?: boolean;
    configuredConfig?: CompanionConfig;
    status: CompanionStatus;
    sessions: CompanionSession[];
    setup?: CompanionSetupInfo;
    trust?: CompanionTrustMetadata;
    stage?: 'address' | 'trust' | 'https' | 'pair';
    invitation?: { url: string; expiresAt: number };
    pending?: 'enable' | 'disable' | 'invitation' | 'preview' | 'revoke' | 'setup' | 'prepare' | 'export' | 'reset';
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
    private polling = false;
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
        this.state.pending = undefined;
        this.state.wizard = undefined;
        this.state.error = undefined;
        this.pairingBaseline = undefined;
        this.clearInvitation();
        if (this.pollTimer) clearInterval(this.pollTimer);
        this.pollTimer = undefined;
        this.notify();
    }

    async refresh() {
        if (!this.state.open || this.polling) return;
        this.polling = true;
        const generation = this.generation;
        try {
            const [status, sessions] = await Promise.all([this.api.getStatus(), this.api.listSessions()]);
            if (this.state.open && generation === this.generation) {
                this.state.status = status;
                this.state.sessions = sessions;
                if (this.state.wizard === 'pairing' && this.pairingBaseline && sessions.some(session => !this.pairingBaseline!.has(session.id))) {
                    this.state.wizardComplete = true;
                    this.state.continuePairing = false;
                    this.pairingBaseline = undefined;
                    this.clearInvitation();
                }
                this.notify();
            }
        } catch (error) {
            if (this.state.open && generation === this.generation) this.setError(error);
        } finally {
            this.polling = false;
        }
    }

    async refreshSetup() {
        if (!this.state.open || !this.api.getSetupInfo) return;
        const generation = this.generation;
        try {
            const setup = await this.api.getSetupInfo();
            if (this.state.open && generation === this.generation) {
                this.state.setup = setup;
                this.state.trust = setup.trust?.fingerprint ? setup.trust : undefined;
                this.state.stage ??= 'address';
                this.notify();
            }
        } catch (error) { if (this.state.open && generation === this.generation) this.setError(error); }
    }

    startWizard(wizard: 'certificate' | 'pairing') {
        if (this.state.pending) return;
        this.state.error = undefined;
        this.state.wizardComplete = false;
        this.pairingBaseline = undefined;
        this.clearInvitation();
        if (wizard === 'pairing' && !this.state.configuredConfig && !this.state.status.enabled && !this.state.trust) {
            this.state.continuePairing = true;
            wizard = 'certificate';
        }
        this.state.wizard = wizard;
        this.state.replacingTrust = wizard === 'certificate' && !!this.state.trust;
        this.state.stage = wizard === 'certificate' ? 'address' : 'https';
        this.notify();
    }

    configureCertificate(config: CompanionConfig) {
        if (this.state.pending || this.state.status.enabled || this.state.wizard !== 'certificate') return;
        const configured = { ...config, certificateMode: 'advanced' as const };
        for (const field of ['bindAddress', 'advertisedOrigin', 'certificatePath', 'privateKeyPath'] as const) {
            configured[field] = configured[field].trim();
        }
        try {
            const origin = new URL(configured.advertisedOrigin);
            if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw new Error();
            if (!configured.certificatePath || !configured.privateKeyPath) throw new Error();
        } catch {
            this.setError(new Error('Enter an HTTPS origin, certificate path, and private key path.'));
            return;
        }
        configured.bindAddress ||= '0.0.0.0:8443';
        this.state.configuredConfig = configured;
        this.state.error = undefined;
        this.state.wizardComplete = true;
        this.notify();
    }

    async startConfiguredCompanion() {
        const config = this.state.configuredConfig ?? (this.state.trust?.leafHost ? {
            bindAddress: '0.0.0.0:8443', advertisedOrigin: this.state.trust.leafHost,
            certificateMode: 'managed' as const, certificatePath: '', privateKeyPath: '',
        } : undefined);
        if (!config) {
            this.startWizard('certificate');
            this.state.continuePairing = true;
            this.notify();
            return;
        }
        await this.enable(config);
    }

    private useManagedCertificate(trust: CompanionTrustMetadata) {
        this.state.trust = trust;
        this.state.configuredConfig = {
            bindAddress: '0.0.0.0:8443', advertisedOrigin: trust.leafHost || '',
            certificateMode: 'managed', certificatePath: '', privateKeyPath: '',
        };
        this.state.stage = 'trust';
        this.state.wizardComplete = this.state.wizard === 'certificate';
    }

    returnToOverview() {
        if (this.state.pending) return;
        this.state.wizard = undefined;
        this.state.wizardComplete = false;
        this.state.error = undefined;
        this.pairingBaseline = undefined;
        this.clearInvitation();
        this.notify();
        void this.refresh();
        void this.refreshSetup();
    }

    setStage(stage: NonNullable<LinkPhoneState['stage']>) {
        this.clearInvitation();
        this.state.error = undefined;
        this.pairingBaseline = undefined;
        this.state.stage = stage;
        this.notify();
    }

    async prepareTrust(host: string) {
        if (this.state.pending || !this.api.prepareTrust) return;
        const generation = this.generation;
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
        if (this.state.pending || !this.api.resetTrust) return;
        const generation = this.generation;
        this.clearInvitation(); this.state.pending = 'reset'; this.state.error = undefined; this.notify();
        try { await this.api.resetTrust(); if (this.state.open && generation === this.generation) { this.state.trust = undefined; this.state.stage = 'address'; await this.refreshSetup(); } }
        catch (error) { if (this.state.open && generation === this.generation) this.setError(error); }
        finally { if (generation === this.generation) { this.state.pending = undefined; this.notify(); } }
    }

    async replaceTrust(host: string) {
        if (this.state.pending || this.state.status.enabled || !host || !this.api.resetTrust || !this.api.prepareTrust) return;
        const generation = this.generation;
        this.clearInvitation(); this.state.pending = 'reset'; this.state.error = undefined; this.notify();
        try {
            await this.api.resetTrust();
            if (!this.state.open || generation !== this.generation) return;
            this.state.trust = undefined;
            if (this.state.configuredConfig?.certificateMode === 'managed') this.state.configuredConfig = undefined;
            this.state.stage = 'address';
            const trust = await this.api.prepareTrust(host);
            if (this.state.open && generation === this.generation) { this.useManagedCertificate(trust); }
        } catch (error) { if (this.state.open && generation === this.generation) this.setError(error); }
        finally { if (generation === this.generation) { this.state.pending = undefined; this.notify(); } }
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
                this.state.stage = 'https';
                await this.refresh();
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
        this.clearInvitation();
        const baseline = new Set(this.state.sessions.map(session => session.id));
        this.state.pending = 'invitation';
        this.state.error = undefined;
        this.notify();
        try {
            const invitation = await this.api.createInvitation();
            const expiresAt = new Date(invitation.expiresAt).getTime();
            if (!Number.isFinite(expiresAt)) throw new Error('The companion returned an invalid invitation expiry');
            if (this.state.open && generation === this.generation && expiresAt > this.now()) {
                this.state.invitation = { url: invitation.url, expiresAt };
                this.pairingBaseline ??= baseline;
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
        try {
            await this.clipboard.writeText(invitation.url);
            if (generation !== this.generation || this.state.invitation !== invitation) return;
            this.state.error = undefined;
        } catch (error) {
            if (generation === this.generation && this.state.invitation === invitation) this.setError(error);
        }
        this.notify();
    }

    async openMobilePreview() {
        if (!this.state.open || !this.state.status.enabled || this.state.pending || !this.openURL) return;
        const generation = this.generation;
        const origin = this.state.status.advertisedOrigin;
        this.clearInvitation();
        this.pairingBaseline = undefined;
        this.state.pending = 'preview';
        this.state.error = undefined;
        this.notify();
        try {
            const invitation = await this.api.createInvitation();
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
        } catch (error) {
            if (this.state.open && generation === this.generation) this.setError(error);
        } finally {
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

    expireInvitation() {
        if (this.state.invitation && this.state.invitation.expiresAt <= this.now()) this.clearInvitation();
    }

    private clearInvitation() {
        this.state.invitation = undefined;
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

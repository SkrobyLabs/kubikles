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
    status: CompanionStatus;
    sessions: CompanionSession[];
    setup?: CompanionSetupInfo;
    trust?: CompanionTrustMetadata;
    stage?: 'address' | 'trust' | 'https' | 'pair';
    invitation?: { url: string; expiresAt: number };
    pending?: 'enable' | 'disable' | 'invitation' | 'revoke' | 'setup' | 'prepare' | 'export' | 'reset';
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

    constructor(private api: CompanionAPI, private clipboard: ClipboardWriter, private now = () => Date.now()) {}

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
                this.state.error = undefined;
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

    setStage(stage: NonNullable<LinkPhoneState['stage']>) {
        this.clearInvitation();
        this.state.stage = stage;
        this.notify();
    }

    async prepareTrust(host: string) {
        if (this.state.pending || !this.api.prepareTrust) return;
        const generation = this.generation;
        this.state.pending = 'prepare'; this.state.error = undefined; this.notify();
        try {
            const trust = await this.api.prepareTrust(host);
            if (this.state.open && generation === this.generation) { this.state.trust = trust; this.state.stage = 'trust'; }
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
            this.state.stage = 'address';
            const trust = await this.api.prepareTrust(host);
            if (this.state.open && generation === this.generation) { this.state.trust = trust; this.state.stage = 'trust'; }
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
        this.state.pending = 'invitation';
        this.state.error = undefined;
        this.notify();
        try {
            const invitation = await this.api.createInvitation();
            const expiresAt = new Date(invitation.expiresAt).getTime();
            if (!Number.isFinite(expiresAt)) throw new Error('The companion returned an invalid invitation expiry');
            if (this.state.open && generation === this.generation && expiresAt > this.now()) {
                this.state.invitation = { url: invitation.url, expiresAt };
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
        try {
            await this.clipboard.writeText(invitation.url);
            this.state.error = undefined;
        } catch (error) {
            this.setError(error);
        }
        this.notify();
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
        this.state.error = error instanceof Error ? error.message : 'The companion request failed';
        this.notify();
    }

    private notify() {
        const state = this.snapshot();
        this.listeners.forEach(listener => listener(state));
    }
}

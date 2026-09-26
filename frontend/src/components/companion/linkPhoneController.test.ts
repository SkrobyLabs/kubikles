import { describe, expect, it, vi } from 'vitest';
import { LinkPhoneController, type CompanionAPI } from './linkPhoneController';

const session = { id: 'one', label: 'Phone', browser: 'Safari', pairedAt: '2026-01-01T00:00:00Z', lastSeen: '2026-01-01T00:00:01Z' };

function fakeAPI(overrides: Partial<CompanionAPI> = {}): CompanionAPI {
    return {
        getStatus: vi.fn().mockResolvedValue({ enabled: true, bindAddress: '0.0.0.0:8443', advertisedOrigin: 'https://phone.example:8443' }),
        enable: vi.fn().mockResolvedValue(undefined), disable: vi.fn().mockResolvedValue(undefined),
        createInvitation: vi.fn().mockResolvedValue({ url: 'https://phone.example:8443/companion/#pair=secret', expiresAt: '2026-01-01T00:05:00Z' }),
        listSessions: vi.fn().mockResolvedValue([session]), revokeSession: vi.fn().mockResolvedValue(undefined), ...overrides,
    };
}

describe('LinkPhoneController', () => {
    it('loads saved trust and starts without preparing, exporting or pairing', async () => {
        const trust = { label: 'Saved root', fingerprint: 'AA', expiresAt: '2030-01-01', leafHost: 'kubikles.local' };
        const api = fakeAPI({
            getStatus: vi.fn().mockResolvedValue({ enabled: false, bindAddress: '', advertisedOrigin: '' }),
            getSetupInfo: vi.fn().mockResolvedValue({ managedAvailable: true, addresses: [], trust }),
            prepareTrust: vi.fn(), exportTrust: vi.fn(), resetTrust: vi.fn(),
        });
        const controller = new LinkPhoneController(api, { writeText: vi.fn() });
        controller.open();
        await controller.refreshSetup();
        expect(controller.snapshot().trust).toEqual(trust);
        await controller.enable({ certificateMode: 'managed', advertisedOrigin: trust.leafHost, bindAddress: '', certificatePath: '', privateKeyPath: '' });
        expect(api.enable).toHaveBeenCalledOnce();
        expect(api.prepareTrust).not.toHaveBeenCalled();
        expect(api.resetTrust).not.toHaveBeenCalled();
        expect(api.exportTrust).not.toHaveBeenCalled();
        expect(api.createInvitation).not.toHaveBeenCalled();
        controller.close();
    });

    it('creates a replacement root only through the explicit replacement action', async () => {
        const trust = { label: 'New root', fingerprint: 'BB', expiresAt: '2030-01-01', leafHost: 'kubikles.local' };
        const api = fakeAPI({ getStatus: vi.fn().mockResolvedValue({ enabled: false, bindAddress: '', advertisedOrigin: '' }), resetTrust: vi.fn().mockResolvedValue(undefined), prepareTrust: vi.fn().mockResolvedValue(trust) });
        const controller = new LinkPhoneController(api, { writeText: vi.fn() });
        controller.open();
        await vi.waitFor(() => expect(controller.snapshot().status.enabled).toBe(false));
        await controller.replaceTrust('kubikles.local');
        expect(api.resetTrust).toHaveBeenCalledOnce();
        expect(api.prepareTrust).toHaveBeenCalledWith('kubikles.local');
        expect(controller.snapshot().trust).toEqual(trust);
        expect(api.createInvitation).not.toHaveBeenCalled();
        controller.close();
    });

    it('uses exactly the invitation URL for copy and clears it when closed or expired', async () => {
        let now = Date.parse('2026-01-01T00:00:00Z');
        const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
        const controller = new LinkPhoneController(fakeAPI(), clipboard, () => now);
        controller.open();
        await controller.createInvitation();
        await controller.copyInvitation();
        expect(clipboard.writeText).toHaveBeenCalledWith('https://phone.example:8443/companion/#pair=secret');
        now = Date.parse('2026-01-01T00:05:00Z');
        expect(controller.snapshot().invitation).toBeUndefined();
        controller.close();
        expect(controller.snapshot().invitation).toBeUndefined();
    });

    it('clears an old invitation before replacement and ignores a late closed response', async () => {
        let resolveInvitation: (value: any) => void = () => {};
        const api = fakeAPI({ createInvitation: vi.fn(() => new Promise<any>(resolve => { resolveInvitation = resolve; })) });
        const controller = new LinkPhoneController(api, { writeText: vi.fn() }, () => Date.parse('2026-01-01T00:00:00Z'));
        controller.open();
        const pending = controller.createInvitation();
        controller.close();
        resolveInvitation({ url: 'https://phone.example/companion/#pair=late', expiresAt: '2026-01-01T00:05:00Z' });
        await pending;
        expect(controller.snapshot().invitation).toBeUndefined();
    });

    it('revokes only the selected session and keeps failures visible', async () => {
        const api = fakeAPI({ listSessions: vi.fn().mockResolvedValue([session, { ...session, id: 'two' }]) });
        const controller = new LinkPhoneController(api, { writeText: vi.fn() });
        controller.open();
        await controller.refresh();
        await controller.revokeSession('one');
        expect(controller.snapshot().sessions.map(value => value.id)).toEqual(['two']);
        (api.revokeSession as any).mockRejectedValueOnce(new Error('offline'));
        await controller.revokeSession('two');
        expect(controller.snapshot().sessions.map(value => value.id)).toEqual(['two']);
        expect(controller.snapshot().error).toBe('offline');
        controller.close();
    });

    it('keeps trust setup separate from HTTPS acknowledgement and pairing', async () => {
        const api = fakeAPI({
            getSetupInfo: vi.fn().mockResolvedValue({ managedAvailable: true, addresses: [{ interface: 'en0', address: '192.168.1.4', label: 'en0 — 192.168.1.4' }], trust: {} }),
            prepareTrust: vi.fn().mockResolvedValue({ label: 'Kubikles Companion abc', fingerprint: 'AA', expiresAt: '2030-01-01T00:00:00Z', leafHost: '192.168.1.4' }),
            exportTrust: vi.fn().mockResolvedValue(undefined),
            resetTrust: vi.fn().mockResolvedValue(undefined),
        });
        const controller = new LinkPhoneController(api, { writeText: vi.fn() });
        controller.open();
        await controller.refreshSetup();
        await controller.prepareTrust('192.168.1.4');
        expect(controller.snapshot().stage).toBe('trust');
        expect(api.createInvitation).not.toHaveBeenCalled();
        await controller.exportTrust('mobileconfig');
        expect(api.exportTrust).toHaveBeenCalledWith('mobileconfig');
        controller.setStage('https');
        expect(controller.snapshot().invitation).toBeUndefined();
        controller.setStage('pair');
        await controller.createInvitation();
        expect(api.createInvitation).toHaveBeenCalledOnce();
        controller.close();
    });
});

const savedTrust = { label: 'Root', fingerprint: 'AA', expiresAt: '2030-01-01', leafHost: 'kubikles.local' };
const stopped = { enabled: false, bindAddress: '', advertisedOrigin: '' };

async function openController(overrides: Partial<CompanionAPI> = {}) {
    const api = fakeAPI(overrides);
    const controller = new LinkPhoneController(api, { writeText: vi.fn() }, () => Date.parse('2026-01-01T00:00:00Z'));
    controller.open();
    await vi.waitFor(() => expect(api.listSessions).toHaveBeenCalled());
    await controller.refreshSetup();
    return { api, controller };
}

describe('dedicated wizard journeys', () => {
    it('routes pairing through certificate generation then returns to a continue action', async () => {
        const { api, controller } = await openController({
            getStatus: vi.fn().mockResolvedValue(stopped),
            prepareTrust: vi.fn().mockResolvedValue(savedTrust),
        });
        try {
            controller.startWizard('pairing');
            expect(controller.snapshot()).toMatchObject({ wizard: 'certificate', continuePairing: true, wizardComplete: false });
            await controller.prepareTrust('kubikles.local');
            expect(controller.snapshot()).toMatchObject({ wizard: 'certificate', wizardComplete: true, trust: savedTrust });
            controller.returnToOverview();
            expect(controller.snapshot()).toMatchObject({ wizard: undefined, continuePairing: true, trust: savedTrust });
            controller.startWizard('pairing');
            expect(controller.snapshot().wizard).toBe('pairing');
            expect(api.createInvitation).not.toHaveBeenCalled();
        } finally { controller.close(); }
    });

    it('preserves saved trust and sessions on cancel and refreshes the overview', async () => {
        const { api, controller } = await openController({ getSetupInfo: vi.fn().mockResolvedValue({ managedAvailable: true, addresses: [], trust: savedTrust }) });
        try {
            controller.startWizard('pairing');
            controller.setStage('pair');
            await controller.createInvitation();
            expect(controller.snapshot().invitation).toBeDefined();
            vi.mocked(api.getStatus).mockClear();
            vi.mocked(api.getSetupInfo!).mockClear();
            controller.returnToOverview();
            expect(controller.snapshot()).toMatchObject({ wizard: undefined, invitation: undefined, trust: savedTrust, sessions: [session] });
            expect(api.getStatus).toHaveBeenCalledOnce();
            expect(api.getSetupInfo).toHaveBeenCalledOnce();
        } finally { controller.close(); }
    });

    it('completes pairing only when a new phone session appears after an invitation', async () => {
        const { api, controller } = await openController();
        try {
            controller.startWizard('pairing');
            await controller.refresh();
            expect(controller.snapshot().wizardComplete).toBe(false);
            controller.setStage('pair');
            await controller.createInvitation();
            await controller.refresh();
            expect(controller.snapshot().wizardComplete).toBe(false);
            vi.mocked(api.listSessions).mockResolvedValue([session, { ...session, id: 'new-phone' }]);
            await controller.refresh();
            expect(controller.snapshot()).toMatchObject({ wizard: 'pairing', wizardComplete: true, invitation: undefined });
            controller.returnToOverview();
            expect(controller.snapshot().sessions).toHaveLength(2);
        } finally { controller.close(); }
    });

    it('keeps generation errors inside the wizard across polling and allows retry', async () => {
        const { api, controller } = await openController({
            getStatus: vi.fn().mockResolvedValue(stopped),
            prepareTrust: vi.fn().mockRejectedValueOnce(new Error('Invalid address')).mockResolvedValue(savedTrust),
        });
        try {
            controller.startWizard('certificate');
            await controller.prepareTrust('bad address');
            await controller.refresh();
            expect(controller.snapshot()).toMatchObject({ wizard: 'certificate', wizardComplete: false, error: 'Invalid address' });
            await controller.prepareTrust('kubikles.local');
            expect(controller.snapshot()).toMatchObject({ wizardComplete: true, error: undefined });
            expect(api.prepareTrust).toHaveBeenCalledTimes(2);
            controller.returnToOverview();
            expect(controller.snapshot().error).toBeUndefined();
        } finally { controller.close(); }
    });

    it('keeps regeneration in its wizard and requires stopping the active companion', async () => {
        const { api, controller } = await openController({
            getSetupInfo: vi.fn().mockResolvedValue({ managedAvailable: true, addresses: [], trust: savedTrust }),
            resetTrust: vi.fn().mockResolvedValue(undefined), prepareTrust: vi.fn().mockResolvedValue({ ...savedTrust, fingerprint: 'BB' }),
        });
        try {
            controller.startWizard('certificate');
            expect(controller.snapshot().replacingTrust).toBe(true);
            await controller.replaceTrust('kubikles.local');
            expect(api.resetTrust).not.toHaveBeenCalled();
            await controller.disable();
            await controller.replaceTrust('kubikles.local');
            expect(api.resetTrust).toHaveBeenCalledOnce();
            expect(controller.snapshot()).toMatchObject({ wizard: 'certificate', wizardComplete: true, trust: { fingerprint: 'BB' } });
        } finally { controller.close(); }
    });

    it('does not leave a pending wizard or restore late results after closing', async () => {
        let resolveTrust!: (value: typeof savedTrust) => void;
        const { controller } = await openController({ prepareTrust: vi.fn(() => new Promise<typeof savedTrust>(resolve => { resolveTrust = resolve; })) });
        controller.startWizard('certificate');
        const pending = controller.prepareTrust('kubikles.local');
        controller.returnToOverview();
        expect(controller.snapshot().wizard).toBe('certificate');
        controller.close();
        resolveTrust(savedTrust);
        await pending;
        expect(controller.snapshot()).toMatchObject({ open: false, wizard: undefined, pending: undefined });
        expect(controller.snapshot().trust).toBeUndefined();
    });

    it('allows supplied advanced certificates without generating managed trust', async () => {
        const { controller } = await openController({ getStatus: vi.fn().mockResolvedValue(stopped) });
        try {
            controller.startWizard('certificate');
            controller.configureCertificate({ certificateMode: 'advanced', bindAddress: '0.0.0.0:9443', advertisedOrigin: 'https://phone.example:9443', certificatePath: '/cert.pem', privateKeyPath: '/key.pem' });
            expect(controller.snapshot()).toMatchObject({ wizard: 'certificate', wizardComplete: true });
            controller.returnToOverview();
            controller.startWizard('pairing');
            expect(controller.snapshot().wizard).toBe('pairing');
        } finally { controller.close(); }
    });
});


it('starts pairing with the applied certificate settings after cancelled or invalid edits', async () => {
    const { api, controller } = await openController({ getStatus: vi.fn().mockResolvedValue(stopped) });
    const config = { certificateMode: 'advanced' as const, bindAddress: '0.0.0.0:9443', advertisedOrigin: 'https://phone.example:9443', certificatePath: '/cert.pem', privateKeyPath: '/key.pem' };
    try {
        controller.startWizard('certificate');
        controller.configureCertificate(config);
        controller.returnToOverview();
        controller.startWizard('certificate');
        controller.configureCertificate({ ...config, certificatePath: '' });
        expect(controller.snapshot().wizardComplete).toBe(false);
        expect(controller.snapshot().error).toBeDefined();
        controller.returnToOverview();
        controller.startWizard('pairing');
        await controller.startConfiguredCompanion();
        expect(api.enable).toHaveBeenCalledWith(config);
        expect(controller.snapshot().configuredConfig).toEqual(config);
    } finally { controller.close(); }
});

it('uses saved managed trust when pairing without asking for configuration', async () => {
    const { api, controller } = await openController({
        getStatus: vi.fn().mockResolvedValue(stopped),
        getSetupInfo: vi.fn().mockResolvedValue({ managedAvailable: true, addresses: [], trust: savedTrust }),
    });
    try {
        controller.startWizard('pairing');
        await controller.startConfiguredCompanion();
        expect(api.enable).toHaveBeenCalledWith({ certificateMode: 'managed', advertisedOrigin: savedTrust.leafHost, bindAddress: '0.0.0.0:8443', certificatePath: '', privateKeyPath: '' });
    } finally { controller.close(); }
});

it.each([
    'The configured address 100.64.85.70 is unavailable. Start Tailscale and retry.',
    { message: 'Port 8443 is already in use.' },
    new Error('Certificate has expired.'),
])('preserves desktop startup diagnostics for retry', async failure => {
    const { api, controller } = await openController({
        getStatus: vi.fn().mockResolvedValue(stopped),
        getSetupInfo: vi.fn().mockResolvedValue({ managedAvailable: true, addresses: [], trust: savedTrust }),
        enable: vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined),
    });
    try {
        controller.startWizard('pairing');
        await controller.startConfiguredCompanion();
        await controller.refresh();
        expect(controller.snapshot().error).toBe(typeof failure === 'string' ? failure : failure.message);
        expect(controller.snapshot().wizard).toBe('pairing');
        await controller.startConfiguredCompanion();
        expect(api.enable).toHaveBeenCalledTimes(2);
        expect(controller.snapshot().error).toBeUndefined();
    } finally { controller.close(); }
});

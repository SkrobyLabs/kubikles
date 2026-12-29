import { describe, expect, it, vi } from 'vitest';
import { LinkPhoneController, type CompanionAPI, type CompanionInvitation } from './linkPhoneController';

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
        await controller.resetTrust();
        expect(api.prepareTrust).not.toHaveBeenCalled();
        await controller.prepareTrust('kubikles.local');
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

    it('offers recovery on clipboard refusal or rejection without exposing pairing data', async () => {
        const writeText = vi.fn().mockResolvedValueOnce(false)
            .mockRejectedValueOnce(new Error('failed to write #pair=secret'))
            .mockResolvedValueOnce(undefined);
        const controller = new LinkPhoneController(fakeAPI(), { writeText }, () => Date.parse('2026-01-01T00:00:00Z'));
        controller.open();
        await controller.createInvitation();
        for (let i = 0; i < 2; i++) {
            await controller.copyInvitation();
            expect(controller.snapshot().invitationCopied).toBe(false);
            expect(controller.snapshot().error).toBe('Could not copy the invitation. Scan the code or try again.');
        }
        await controller.copyInvitation();
        expect(controller.snapshot().invitationCopied).toBe(true);
        expect(controller.snapshot().error).toBeUndefined();
        controller.close();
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

describe('desktop mobile preview', () => {
    const now = () => Date.parse('2026-01-01T00:00:00Z');
    const invitation = { url: 'https://phone.example:8443/companion/#pair=preview-secret-token', expiresAt: '2026-01-01T00:05:00Z' };

    async function setup(overrides: Partial<CompanionAPI> = {}, opener = vi.fn<(url: string) => void | Promise<void>>()) {
        const api = fakeAPI(overrides);
        const controller = new LinkPhoneController(api, { writeText: vi.fn() }, now, opener);
        controller.open();
        await vi.waitFor(() => expect(controller.snapshot().sessions).toEqual([session]));
        return { api, controller, opener };
    }

    it('opens a fresh normal invitation and clears the superseded phone invitation and pairing baseline', async () => {
        const { api, controller, opener } = await setup();
        try {
            controller.startWizard('pairing');
            await controller.createInvitation();
            expect(controller.snapshot().invitation).toBeDefined();
            vi.mocked(api.createInvitation).mockResolvedValueOnce(invitation);
            await controller.openMobilePreview();
            expect(api.createInvitation).toHaveBeenCalledTimes(2);
            expect(opener).toHaveBeenCalledWith('https://phone.example:8443/companion/preview/#pair=preview-secret-token');
            expect(controller.snapshot()).toMatchObject({ invitation: undefined, pending: undefined, error: undefined });
            vi.mocked(api.listSessions).mockResolvedValue([session, { ...session, id: 'preview' }]);
            await controller.refresh();
            expect(controller.snapshot().wizardComplete).toBe(false);
        } finally { controller.close(); }
    });

    it('does not launch while stopped or after closing', async () => {
        const { api, controller, opener } = await setup({ getStatus: vi.fn().mockResolvedValue(stopped) });
        try {
            await controller.openMobilePreview();
            expect(api.createInvitation).not.toHaveBeenCalled();
            controller.close();
            await controller.openMobilePreview();
            expect(api.createInvitation).not.toHaveBeenCalled();
            expect(opener).not.toHaveBeenCalled();
        } finally { controller.close(); }
    });

    it('ignores a late invitation after the dialog is closed and reopened', async () => {
        let resolveInvitation!: (value: CompanionInvitation) => void;
        const { api, controller, opener } = await setup({
            createInvitation: vi.fn(() => new Promise<CompanionInvitation>(resolve => { resolveInvitation = resolve; })),
        });
        try {
            const pending = controller.openMobilePreview();
            await controller.openMobilePreview();
            expect(api.createInvitation).toHaveBeenCalledOnce();
            expect(controller.snapshot().pending).toBe('preview');
            controller.close();
            controller.open();
            resolveInvitation(invitation);
            await pending;
            expect(opener).not.toHaveBeenCalled();
            expect(controller.snapshot()).toMatchObject({ pending: undefined, error: undefined, invitation: undefined });
        } finally { controller.close(); }
    });

    it.each([
        { ...invitation, expiresAt: '2025-12-31T23:59:59Z' },
        { ...invitation, expiresAt: 'invalid' },
        { ...invitation, url: 'https://other.example/companion/#pair=secret' },
        { ...invitation, url: 'http://phone.example:8443/companion/#pair=secret' },
        { ...invitation, url: 'https://phone.example:8443/companion/' },
        { ...invitation, url: 'https://phone.example:8443/companion/#pair=short' },
        { ...invitation, url: 'https://phone.example:8443/companion/#pair=preview-secret-token&extra=1' },
    ])('rejects an expired or invalid invitation %# without launching', async invalidInvitation => {
        const { controller, opener } = await setup({ createInvitation: vi.fn().mockResolvedValue(invalidInvitation) });
        try {
            await controller.openMobilePreview();
            expect(opener).not.toHaveBeenCalled();
            expect(controller.snapshot().error).toMatch(/invitation.*(expired|invalid)|invalid preview invitation/);
            expect(controller.snapshot().pending).toBeUndefined();
            expect(controller.snapshot().invitation).toBeUndefined();
        } finally { controller.close(); }
    });

    it('keeps invitation and browser errors visible and allows retry', async () => {
        const opener = vi.fn<(url: string) => void | Promise<void>>().mockRejectedValueOnce(new Error('Browser unavailable')).mockResolvedValue(undefined);
        const { api, controller } = await setup({ createInvitation: vi.fn().mockRejectedValueOnce(new Error('Companion stopped')).mockResolvedValue(invitation) }, opener);
        try {
            await controller.openMobilePreview();
            expect(controller.snapshot().error).toBe('Companion stopped');
            expect(opener).not.toHaveBeenCalled();
            await controller.openMobilePreview();
            expect(controller.snapshot().error).toBe('Browser unavailable');
            await controller.openMobilePreview();
            expect(api.createInvitation).toHaveBeenCalledTimes(3);
            expect(opener).toHaveBeenCalledTimes(2);
            expect(controller.snapshot()).toMatchObject({ error: undefined, pending: undefined });
        } finally { controller.close(); }
    });
});

async function openController(overrides: Partial<CompanionAPI> = {}) {
    const api = fakeAPI(overrides);
    const controller = new LinkPhoneController(api, { writeText: vi.fn() }, () => Date.parse('2026-01-01T00:00:00Z'));
    controller.open();
    await vi.waitFor(() => expect(api.listSessions).toHaveBeenCalled());
    await controller.refreshSetup();
    return { api, controller };
}

describe('dedicated wizard journeys', () => {
    it('continues from first-time address setup to an explicit start without returning to the overview', async () => {
        const { api, controller } = await openController({
            getStatus: vi.fn().mockResolvedValue(stopped),
            prepareTrust: vi.fn().mockResolvedValue(savedTrust),
        });
        try {
            controller.startWizard('pairing');
            expect(controller.snapshot()).toMatchObject({ wizard: 'certificate', continuePairing: true, wizardComplete: false });
            await controller.prepareTrust('kubikles.local');
            expect(controller.snapshot()).toMatchObject({ wizard: 'pairing', wizardComplete: false, trust: savedTrust, stage: 'trust' });
            expect(api.enable).not.toHaveBeenCalled();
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

    it('requires a stopped listener and an explicit reset before creating a different root', async () => {
        const { api, controller } = await openController({
            getSetupInfo: vi.fn().mockResolvedValue({ managedAvailable: true, addresses: [], trust: savedTrust }),
            resetTrust: vi.fn().mockResolvedValue(undefined), prepareTrust: vi.fn().mockResolvedValue({ ...savedTrust, fingerprint: 'BB' }),
        });
        try {
            controller.startWizard('certificate');
            await controller.resetTrust();
            expect(api.resetTrust).not.toHaveBeenCalled();
            await controller.disable();
            await controller.resetTrust();
            expect(api.resetTrust).toHaveBeenCalledOnce();
            expect(api.prepareTrust).not.toHaveBeenCalled();
            await controller.prepareTrust('kubikles.local');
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

describe('invitation and setup recovery', () => {
    it('keeps the displayed invitation until the backend confirms cancellation', async () => {
        const cancel = vi.fn().mockRejectedValueOnce(new Error('Unable to cancel')).mockResolvedValue(undefined);
        const { controller } = await openController({
            cancelInvitation: cancel,
            createInvitation: vi.fn().mockResolvedValue({ id: 'abc', url: 'https://phone.example:8443/companion/#pair=example', expiresAt: '2026-01-01T00:05:00Z' }),
        });
        try {
            controller.startWizard('pairing');
            controller.setStage('pair');
            await controller.createInvitation();
            expect(await controller.cancelInvitation()).toBe(false);
            expect(controller.snapshot().error).toBe('Unable to cancel');
            expect(controller.snapshot().invitation?.id).toBe('abc');
            expect(await controller.cancelInvitation()).toBe(true);
            expect(controller.snapshot().invitation).toBeUndefined();
            expect(cancel.mock.calls).toEqual([['abc'], ['abc']]);
        } finally { controller.close(); }
    });

    it('discards an undelivered invitation after closing the dialog', async () => {
        const cancel = vi.fn().mockResolvedValue(undefined);
        let resolve!: (value: CompanionInvitation) => void;
        const { controller } = await openController({
            cancelInvitation: cancel,
            createInvitation: () => new Promise<CompanionInvitation>(accept => { resolve = accept; }),
        });
        const pending = controller.createInvitation();
        controller.close();
        resolve({ id: 'stale', url: 'https://phone.example:8443/companion/#pair=example', expiresAt: '2026-01-01T00:05:00Z' });
        await pending;
        expect(cancel).toHaveBeenCalledWith('stale');
        expect(controller.snapshot().invitation).toBeUndefined();
    });

    it('discards late status and session snapshots after a successful stop', async () => {
        const { controller, api } = await openController();
        try {
            let resolve!: (value: typeof stopped) => void;
            vi.mocked(api.getStatus).mockImplementationOnce(() => new Promise(accept => { resolve = accept; }));
            const poll = controller.refresh(true);
            await controller.disable();
            resolve({ enabled: true, advertisedOrigin: 'https://old.example', bindAddress: '0.0.0.0:8443' });
            await poll;
            expect(controller.snapshot()).toMatchObject({ status: stopped, sessions: [] });
        } finally { controller.close(); }
    });

    it('keeps a trusted root when editing the address', async () => {
        const { controller, api } = await openController({
            getStatus: vi.fn().mockResolvedValue(stopped),
            getSetupInfo: vi.fn().mockResolvedValue({ managedAvailable: true, addresses: [], trust: savedTrust }),
            resetTrust: vi.fn(),
            prepareTrust: vi.fn().mockResolvedValue({ ...savedTrust, leafHost: '192.0.2.42' }),
        });
        try {
            controller.startWizard('certificate');
            await controller.prepareTrust('192.0.2.42');
            expect(api.resetTrust).not.toHaveBeenCalled();
            expect(controller.snapshot()).toMatchObject({ savedAddressChanged: true, wizardComplete: true, trust: { leafHost: '192.0.2.42' } });
        } finally { controller.close(); }
    });
});

it('ignores file dialogs that finish after Link phone closed or reopened', async () => {
    let finish!: (path: string) => void;
    const selectTLSFile = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    const { controller } = await openController({ getStatus: vi.fn().mockResolvedValue(stopped), selectTLSFile });
    try {
        controller.startWizard('certificate');
        const selection = controller.selectTLSFile('certificatePath');
        expect(controller.snapshot().pending).toBe('browse');
        await controller.selectTLSFile('privateKeyPath');
        expect(selectTLSFile).toHaveBeenCalledTimes(1);
        controller.close();
        controller.open();
        finish('C:\\TLS Files\\my.pem');
        expect(await selection).toBeUndefined();
        expect(controller.snapshot().pending).toBeUndefined();
    } finally { controller.close(); }
});

it('validates the listener, advertised port and files before keeping supplied settings', async () => {
    const { api, controller } = await openController({ getStatus: vi.fn().mockResolvedValue(stopped) });
    try {
        const config = {
            certificateMode: 'advanced' as const, bindAddress: '[::]:9443', advertisedOrigin: 'https://[fd00::5]:9443',
            certificatePath: 'C:\\Certificates\\file.pem', privateKeyPath: 'C:\\Certificates\\file-key.pem',
        };
        controller.startWizard('certificate');
        for (const fields of [
            { advertisedOrigin: 'https://phone.example' }, { advertisedOrigin: 'http://phone.example:9443' },
            { advertisedOrigin: 'https://0.0.0.0:9443' }, { advertisedOrigin: 'https://phone.example:9443/path' },
            { bindAddress: 'localhost' }, { bindAddress: '0.0.0.0:70000' }, { privateKeyPath: ' ' },
        ]) {
            controller.configureCertificate({ ...config, ...fields });
            expect(controller.snapshot().error).toBeTruthy();
            expect(controller.snapshot().configuredConfig).toBeUndefined();
        }
        controller.configureCertificate(config);
        expect(controller.snapshot().configuredConfig).toEqual(config);
        expect(api.enable).not.toHaveBeenCalled();
    } finally { controller.close(); }
});

it('cancels an invitation if the serving certificate changes between review and creation', async () => {
    const status = {enabled:true,bindAddress:'192.0.2.1:8443',advertisedOrigin:'https://phone.example:8443'};
    const api = fakeAPI({
        getStatus:vi.fn().mockResolvedValueOnce({...status,serverFingerprint:'old'}).mockResolvedValue({...status,serverFingerprint:'new'}),
        createInvitation:vi.fn().mockResolvedValue({id:'one',url:'https://phone.example:8443/companion/#pair=example',expiresAt:new Date(Date.now()+60000)}),
        cancelInvitation:vi.fn().mockResolvedValue(undefined),
    });
    const controller = new LinkPhoneController(api,{writeText:vi.fn()});
    controller.open();
    try {
        await vi.waitFor(() => expect(controller.snapshot().status.serverFingerprint).toBe('old'));
        controller.startWizard('pairing');
        controller.setStage('pair');
        await controller.createInvitation();
        expect(controller.snapshot().invitation).toBeUndefined();
        expect(controller.snapshot().stage).toBe('https');
        expect(api.cancelInvitation).toHaveBeenCalledWith('one');
    } finally { controller.close(); }
});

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

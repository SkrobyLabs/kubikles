import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('wailsjs/runtime/runtime', () => ({ ClipboardSetText: vi.fn() }));
vi.mock('wailsjs/go/app/App', () => ({
    CreateCompanionInvitation: vi.fn(), DisableCompanion: vi.fn(), EnableCompanion: vi.fn(), GetCompanionStatus: vi.fn(),
    ListCompanionSessions: vi.fn(), RevokeCompanionSession: vi.fn(), GetCompanionSetupInfo: vi.fn(),
    PrepareCompanionTrust: vi.fn(), ExportCompanionTrust: vi.fn(), ResetCompanionTrust: vi.fn(),
}));

vi.mock('./linkPhoneController', () => ({
    LinkPhoneController: class {
        snapshot() { return { open: true, status: { enabled: true, bindAddress: '0.0.0.0:8443', advertisedOrigin: 'https://192.168.1.20:8443' }, sessions: [], stage: 'https' as const }; }
        subscribe(listener: (state: { open: boolean; status: { enabled: boolean; bindAddress: string; advertisedOrigin: string }; sessions: never[]; stage: 'https' }) => void) { listener(this.snapshot()); return () => {}; }
        open() {}
        close() {}
        setStage() {}
        disable() {}
        createInvitation() {}
        copyInvitation() {}
        revokeSession() {}
    },
}));

import { LinkPhoneController } from './linkPhoneController';
import LinkPhoneDialog, { TrustInstallationInstructions } from './LinkPhoneDialog';

describe('LinkPhoneDialog trust guidance', () => {
    it('restores the saved address and offers start without repeating certificate setup', () => {
        const snapshot = vi.spyOn(LinkPhoneController.prototype, 'snapshot').mockReturnValue({
            open: true, status: { enabled: false, bindAddress: '', advertisedOrigin: '' }, sessions: [],
            setup: { managedAvailable: true, addresses: [], trust: { label: 'Saved root', fingerprint: 'AA', expiresAt: '2030-01-01', leafHost: 'kubikles.local' } },
            trust: { label: 'Saved root', fingerprint: 'AA', expiresAt: '2030-01-01', leafHost: 'kubikles.local' },
        });
        try {
            const html = renderToStaticMarkup(<LinkPhoneDialog open onClose={() => {}} />);
            expect(html).toContain('value="kubikles.local"');
            expect(html).toContain('Saved certificate');
            expect(html).toContain('Start companion');
            expect(html).toContain('Create new certificate');
            expect(html).not.toContain('Create invitation');
        } finally { snapshot.mockRestore(); }
    });

    it('renders clickable iPhone and Android trust guides with recovery advice', () => {
        const html = renderToStaticMarkup(<TrustInstallationInstructions />);
        expect(html).toContain('<details');
        expect(html).toContain('iPhone and iPad installation help');
        expect(html).toContain('AirDrop it from your own desktop');
        expect(html).toContain('Profile Downloaded');
        expect(html).toContain('Certificate Trust Settings');
        expect(html).toContain('Developer Mode is not required');
        expect(html).toContain('VPN &amp; Device Management');
        expect(html).toContain('Kubikles Companion Trust');
        expect(html).toContain('contact support');
        expect(html).toContain('Android installation help');
        expect(html).toContain('CA certificate');
        expect(html).toContain('Do not choose Wi-Fi or user/client certificate');
        expect(html).toContain('same address prepared above');
    });

    it('keeps phone trust help available while an enabled companion waits for pairing', () => {
        const html = renderToStaticMarkup(<LinkPhoneDialog open onClose={() => {}} />);
        expect(html).toContain('Phone trust installation help');
        expect(html).toContain('Open HTTPS first.');
        expect(html).not.toContain('Pairing QR code');
        expect(html).not.toContain('Expires in');
    });
});

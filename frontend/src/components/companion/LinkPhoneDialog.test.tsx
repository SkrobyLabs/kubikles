import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('wailsjs/runtime/runtime', () => ({ BrowserOpenURL: vi.fn(), ClipboardSetText: vi.fn() }));
vi.mock('wailsjs/go/app/App', () => ({
    CreateCompanionInvitation: vi.fn(), CancelCompanionInvitation: vi.fn(), DisableCompanion: vi.fn(), EnableCompanion: vi.fn(), GetCompanionStatus: vi.fn(),
    ListCompanionSessions: vi.fn(), RevokeCompanionSession: vi.fn(), GetCompanionSetupInfo: vi.fn(),
    SelectCompanionTLSFile: vi.fn(), PrepareCompanionTrust: vi.fn(), ExportCompanionTrust: vi.fn(), ResetCompanionTrust: vi.fn(),
}));

vi.mock('./linkPhoneController', async original => ({
    ...await original<typeof import('./linkPhoneController')>(),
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
import LinkPhoneDialog, { CompanionError, TrustInstallationInstructions } from './LinkPhoneDialog';

describe('LinkPhoneDialog trust guidance', () => {
    it('shows saved status and explicit actions without setup in the overview', () => {
        const snapshot = vi.spyOn(LinkPhoneController.prototype, 'snapshot').mockReturnValue({
            open: true, status: { enabled: false, bindAddress: '', advertisedOrigin: '' }, sessions: [],
            setup: { managedAvailable: true, addresses: [], trust: { label: 'Saved root', fingerprint: 'AA', expiresAt: '2030-01-01', leafHost: 'kubikles.local' } },
            trust: { label: 'Saved root', fingerprint: 'AA', expiresAt: '2030-01-01', leafHost: 'kubikles.local' },
        });
        try {
            const html = renderToStaticMarkup(<LinkPhoneDialog open onClose={() => {}} />);
            expect(html).toContain('kubikles.local');
            expect(html).not.toContain('<input');
            expect(html).toContain('Saved certificate');
            expect(html).toContain('Pair phone');
            expect(html).toContain('Manage certificate');
            expect(html).toContain('Phones that already trust this certificate can skip installation');
            expect(html).not.toContain('Open mobile preview');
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
        expect(html).toContain('After installation, choose Check HTTPS, then open the address on your phone.');
    });

    it('keeps setup instructions out of the compact overview', () => {
        const html = renderToStaticMarkup(<LinkPhoneDialog open onClose={() => {}} />);
        expect(html).not.toContain('Phone trust installation help');
        expect(html).not.toContain('Open HTTPS first.');
        expect(html).not.toContain('Pairing QR code');
        expect(html).not.toContain('Expires in');
    });

    it('offers a live mobile preview with desktop trust guidance when Companion is running', () => {
        const html = renderToStaticMarkup(<LinkPhoneDialog open onClose={() => {}} />);
        expect(html).toContain('Open mobile preview');
        expect(html).toContain('actions change real resources');
        expect(html).toContain('desktop browser must trust the Companion certificate');
    });
});

const savedTrust = { label: 'Saved root', fingerprint: 'AA', expiresAt: '2030-01-01', leafHost: 'kubikles.local' };
it.each([
    { wizard: 'certificate' as const, wizardComplete: false, expected: 'Phone HTTPS name or LAN IP', absent: 'Paired phones' },
    { wizard: 'certificate' as const, wizardComplete: true, expected: 'Certificate generated', absent: 'Phone HTTPS name or LAN IP' },
    { wizard: 'pairing' as const, wizardComplete: false, expected: 'Install the certificate', absent: 'Paired phones' },
    { wizard: 'pairing' as const, wizardComplete: true, expected: 'Phone paired successfully', absent: 'Install the certificate' },
])('renders a dedicated $wizard flow (complete: $wizardComplete)', ({ wizard, wizardComplete, expected, absent }) => {
    const snapshot = vi.spyOn(LinkPhoneController.prototype, 'snapshot').mockReturnValue({
        open: true, status: { enabled: wizard === 'pairing', bindAddress: '', advertisedOrigin: 'https://kubikles.local:8443' }, sessions: [],
        trust: savedTrust, setup: { managedAvailable: true, addresses: [], trust: savedTrust }, wizard, wizardComplete, stage: 'https',
    });
    try {
        const html = renderToStaticMarkup(<LinkPhoneDialog open onClose={() => {}} />);
        expect(html).toContain(expected);
        expect(html).not.toContain(absent);
        expect(html).toContain(wizardComplete ? 'Done' : 'Cancel');
    } finally { snapshot.mockRestore(); }
});


it.each(['managed', 'advanced'] as const)('pairing uses %s configuration without certificate controls', certificateMode => {
    const snapshot = vi.spyOn(LinkPhoneController.prototype, 'snapshot').mockReturnValue({
        open: true, status: { enabled: false, bindAddress: '', advertisedOrigin: '' }, sessions: [],
        wizard: 'pairing', trust: savedTrust,
        configuredConfig: { certificateMode, bindAddress: '0.0.0.0:8443', advertisedOrigin: 'https://configured.example:8443', certificatePath: '/cert.pem', privateKeyPath: '/key.pem' },
    });
    try {
        const html = renderToStaticMarkup(<LinkPhoneDialog open onClose={() => {}} />);
        expect(html).toContain('Use the configured certificate for');
        expect(html).toContain('https://configured.example:8443');
        expect(html).toContain('Start companion');
        expect(html).not.toContain('<input');
        expect(html).not.toContain('Certificate mode');
        expect(html).not.toContain('Certificate path');
        expect(html).not.toContain('Private key path');
    } finally { snapshot.mockRestore(); }
});


it('separates recovery guidance from visible technical error details', () => {
    const html = renderToStaticMarkup(<CompanionError message={'Address unavailable.\n\nReconnect the network, then retry.\n\nDetails: listen tcp: cannot assign requested address'} />);
    expect(html).toContain('Address unavailable.</p>');
    expect(html).toContain('Reconnect the network, then retry.</p>');
    expect(html).toContain('Technical details</p>');
    expect(html).toContain('listen tcp: cannot assign requested address</pre>');
    expect(html).not.toContain('<details');
    expect(html).not.toContain('Try the action again.');
});

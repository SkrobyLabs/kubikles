import { describe, expect, it, vi } from 'vitest';

const methods = [
    'GetCompanionStatus', 'EnableCompanion', 'DisableCompanion',
    'CreateCompanionInvitation', 'CancelCompanionInvitation', 'ListCompanionSessions', 'RevokeCompanionSession',
    'GetCompanionSetupInfo', 'PrepareCompanionTrust', 'ExportCompanionTrust', 'ResetCompanionTrust',
];

describe('native-only companion adapter methods', () => {
    it('rejects server mode without making an HTTP call', async () => {
        const fetch = vi.fn();
        vi.stubGlobal('window', { go: undefined });
        vi.stubGlobal('fetch', fetch);
        const modulePath = './App.ts?server-native-only';
        const app = await import(/* @vite-ignore */ modulePath);
        for (const method of methods) {
            await expect((app as Record<string, (...args: any[]) => Promise<unknown>>)[method]()).rejects.toThrow('desktop application');
        }
        expect(fetch).not.toHaveBeenCalled();
        vi.unstubAllGlobals();
    });

    it('forwards each method to native bindings', async () => {
        const calls = new Map<string, ReturnType<typeof vi.fn>>();
        const bindings = Object.fromEntries(methods.map(method => {
            const call = vi.fn().mockResolvedValue(undefined);
            calls.set(method, call);
            return [method, call];
        }));
        vi.stubGlobal('window', { go: { app: { App: bindings } } });
        const modulePath = './App.ts?desktop-native-only';
        const app = await import(/* @vite-ignore */ modulePath);
        await app.GetCompanionStatus();
        await app.EnableCompanion({ bindAddress: '0.0.0.0:8443' });
        await app.DisableCompanion();
        await app.CreateCompanionInvitation();
        await app.CancelCompanionInvitation('id');
        await app.ListCompanionSessions();
        await app.RevokeCompanionSession('session');
        await app.GetCompanionSetupInfo();
        await app.PrepareCompanionTrust('192.168.1.2');
        await app.ExportCompanionTrust('cer');
        await app.ResetCompanionTrust();
        expect(calls.get('GetCompanionStatus')).toHaveBeenCalledWith();
        expect(calls.get('EnableCompanion')).toHaveBeenCalledWith({ bindAddress: '0.0.0.0:8443' });
        expect(calls.get('DisableCompanion')).toHaveBeenCalledWith();
        expect(calls.get('CreateCompanionInvitation')).toHaveBeenCalledWith();
        expect(calls.get('CancelCompanionInvitation')).toHaveBeenCalledWith('id');
        expect(calls.get('ListCompanionSessions')).toHaveBeenCalledWith();
        expect(calls.get('RevokeCompanionSession')).toHaveBeenCalledWith('session');
        expect(calls.get('GetCompanionSetupInfo')).toHaveBeenCalledWith();
        expect(calls.get('PrepareCompanionTrust')).toHaveBeenCalledWith('192.168.1.2');
        expect(calls.get('ExportCompanionTrust')).toHaveBeenCalledWith('cer');
        expect(calls.get('ResetCompanionTrust')).toHaveBeenCalledWith();
        vi.unstubAllGlobals();
    });
});

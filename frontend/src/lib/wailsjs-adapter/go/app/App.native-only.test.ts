import { describe, expect, it, vi } from 'vitest';

const methods = [
    'SetPluginEnabled', 'SetPluginPermission',
    'GetLocalPluginManager', 'PreviewLocalPlugin', 'InstallLocalPlugin', 'RemoveLocalPlugin',
    'RescanLocalPlugins', 'OpenLocalPluginFolder', 'PreviewLocalPluginRescan', 'ApplyLocalPluginRescan',
    'PreviewLocalPluginFromGit', 'InstallLocalPluginFromGit', 'RunLocalPlugin',
    'PreviewLocalPluginFromURL', 'PreviewLocalPluginURLAsset', 'CheckLocalPluginURLUpdate', 'InstallLocalPluginFromURL',
    'PreviewLocalPluginRelease', 'ApplyLocalPluginRelease', 'SetLocalPluginPinned',
    'GetCompanionStatus', 'EnableCompanion', 'DisableCompanion',
    'CreateCompanionInvitation', 'CancelCompanionInvitation', 'ListCompanionSessions', 'RevokeCompanionSession',
    'GetCompanionSetupInfo', 'PrepareCompanionTrust', 'ExportCompanionTrust', 'ResetCompanionTrust',
];

describe('native-only adapter methods', () => {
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
        await app.SetPluginEnabled('ai', false);
        expect(calls.get('SetPluginEnabled')).toHaveBeenCalledWith('ai', false);
        await app.SetPluginPermission('helm', 'helm.releases.write', false);
        expect(calls.get('SetPluginPermission')).toHaveBeenCalledWith('helm', 'helm.releases.write', false);
        await app.GetLocalPluginManager();
        await app.PreviewLocalPluginRelease('local:notes', '1.1.0', 'old');
        await app.ApplyLocalPluginRelease('local:notes', '1.1.0', 'new', 'old');
        await app.SetLocalPluginPinned('local:notes', 'new', true);
        expect(calls.get('PreviewLocalPluginRelease')).toHaveBeenCalledWith('local:notes', '1.1.0', 'old');
        expect(calls.get('ApplyLocalPluginRelease')).toHaveBeenCalledWith('local:notes', '1.1.0', 'new', 'old');
        expect(calls.get('SetLocalPluginPinned')).toHaveBeenCalledWith('local:notes', 'new', true);
        await app.PreviewLocalPlugin('example.json', '{}');
        await app.InstallLocalPlugin('example.json', '{}');
        await app.PreviewLocalPluginFromGit();
        await app.InstallLocalPluginFromGit('review-token');
        await app.PreviewLocalPluginFromURL('https://github.com/team/tools');
        await app.PreviewLocalPluginURLAsset('menu', 'notes.wasm');
        await app.CheckLocalPluginURLUpdate('local:notes', 'old');
        await app.InstallLocalPluginFromURL('download');
        expect(calls.get('PreviewLocalPluginFromURL')).toHaveBeenCalledWith('https://github.com/team/tools');
        expect(calls.get('PreviewLocalPluginURLAsset')).toHaveBeenCalledWith('menu', 'notes.wasm');
        expect(calls.get('CheckLocalPluginURLUpdate')).toHaveBeenCalledWith('local:notes', 'old');
        expect(calls.get('InstallLocalPluginFromURL')).toHaveBeenCalledWith('download');
        await app.RunLocalPlugin('local:example', 'revision', 'input');
        expect(calls.get('PreviewLocalPluginFromGit')).toHaveBeenCalledWith();
        expect(calls.get('InstallLocalPluginFromGit')).toHaveBeenCalledWith('review-token');
        expect(calls.get('RunLocalPlugin')).toHaveBeenCalledWith('local:example', 'revision', 'input');
        await app.RescanLocalPlugins();
        await app.PreviewLocalPluginRescan();
        await app.ApplyLocalPluginRescan('reviewed');
        expect(calls.get('PreviewLocalPluginRescan')).toHaveBeenCalledWith();
        expect(calls.get('ApplyLocalPluginRescan')).toHaveBeenCalledWith('reviewed');
        await app.OpenLocalPluginFolder();
        await app.RemoveLocalPlugin('local:example', 'revision');
        expect(calls.get('PreviewLocalPlugin')).toHaveBeenCalledWith('example.json', '{}');
        expect(calls.get('InstallLocalPlugin')).toHaveBeenCalledWith('example.json', '{}');
        expect(calls.get('RemoveLocalPlugin')).toHaveBeenCalledWith('local:example', 'revision');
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

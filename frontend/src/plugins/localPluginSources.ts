import {
    ApplyLocalPluginRelease, InstallLocalPlugin, InstallLocalPluginFromGit, InstallLocalPluginFromURL,
    PreviewLocalPlugin, PreviewLocalPluginFromGit, PreviewLocalPluginRelease,
} from 'wailsjs/go/app/App';
import type { app } from 'wailsjs/go/models';
import { downloadAction } from './pluginSettingsModel';
import type { PluginStatus } from './runtime';

// Each source binds installation to the selection the host validated. Review
// and activation don't need to know how to read a file or redeem a Git token.
export interface PluginReview {
    plugin: PluginStatus;
    fileName?: string;
    current?: PluginStatus;
    action?: 'Update plugin' | 'Roll back' | 'Change version' | 'Restore saved copy';
    install: () => Promise<PluginStatus[]>;
}

export function reviewDownload(result: app.LocalPluginURLReview, plugins: PluginStatus[], checking?: PluginStatus): PluginReview {
    const { token, plugin, currentRevision } = result;
    if (!token || !plugin?.local?.download || !plugin.local.revision || !plugin.local.version) {
        throw new Error('Could not verify the selected download. Open the link again.');
    }
    const current = plugins.find(p => p.id === plugin.id);
    if (current?.local?.revision !== (currentRevision || undefined) || (checking && checking.id !== plugin.id)) {
        throw new Error('The installed version changed. Check the plugin again.');
    }
    return {
        plugin, current, action: current?.local?.version ? downloadAction(plugin.local.version, current.local.version) : undefined,
        install: () => InstallLocalPluginFromURL(token),
    };
}

export async function reviewGitPlugin(): Promise<PluginReview | null> {
    const selection = await PreviewLocalPluginFromGit();
    if (!selection) return null;
    const { plugin, token } = selection;
    if (!token || !plugin.local?.git?.commit) throw new Error('Git could not identify the selected commit.');
    return { plugin, install: () => InstallLocalPluginFromGit(token) };
}

export async function reviewPluginFile(name: string, file: Blob): Promise<PluginReview> {
    if (!file.size || file.size > 65536) throw new Error('Choose a nonempty file up to 64 KiB.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const content = name.toLowerCase().endsWith('.wasm')
        ? btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
        : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const plugin = await PreviewLocalPlugin(name, content);
    return { plugin, fileName: name, install: () => InstallLocalPlugin(name, content) };
}

export async function reviewRelease(id: string, version: string, current: string): Promise<PluginReview> {
    const plugin: PluginStatus = await PreviewLocalPluginRelease(id, version, current);
    const revision = plugin.local?.revision;
    if (plugin.id !== id || !revision || plugin.local?.version !== version) {
        throw new Error('The host returned a different release. Reopen the catalog and try again.');
    }
    return { plugin, install: () => ApplyLocalPluginRelease(id, version, revision, current) };
}

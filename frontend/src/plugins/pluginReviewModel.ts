import { localDefinition } from './manifest';
import { compatible, type PluginStatus } from './runtime';

// A routing hint only. The desktop resolves and validates the actual source.
export function linkHint(value: string) {
    if (!value.trim()) return '';
    try {
        const url = new URL(value.trim());
        if (url.protocol !== 'https:' || url.username || url.password) return 'Use public HTTPS without credentials.';
        if (!/^(www\.)?github\.com$/i.test(url.hostname)) return 'Direct download · ' + url.host;
        const [owner, repo, section, action] = url.pathname.split('/').filter(Boolean);
        if (!owner || !repo) return 'Include the repository name.';
        const repository = owner + '/' + repo.replace(/\.git$/, '');
        if (!section || (section === 'releases' && (!action || action === 'latest'))) {
            return 'Latest GitHub release · ' + repository;
        }
        if (section === 'releases') return 'GitHub release · ' + repository;
        if (section === 'blob' || section === 'raw') return 'GitHub file · ' + repository;
        return 'Choose a repository, release or individual file.';
    } catch {
        return '';
    }
}

function sameOrigin(installed: PluginStatus, next: PluginStatus) {
    const a = installed.local?.download;
    const b = next.local?.download;
    if (!a || !b) return !a && !b;
    return a.repository ? a.repository.toLowerCase() === b.repository?.toLowerCase() : a.url === b.url;
}

export function reviewBlocker(candidate: PluginStatus, expected: PluginStatus | undefined, installed: PluginStatus[]) {
    const { local, id } = candidate;
    if (!local || !/^[0-9a-f]{64}$/i.test(local.revision)) return 'The desktop did not return a valid SHA-256 checksum.';
    const definition = localDefinition(candidate);
    if (!definition || !compatible(definition.api, candidate.apiVersion)) {
        return 'The plugin manifest or API is incompatible with this version of Kubikles.';
    }
    if (candidate.readOnlyReason || candidate.uiError) return candidate.readOnlyReason || candidate.uiError;
    if (candidate.active || candidate.enabled || Object.values(candidate.permissions ?? {}).some(Boolean)) {
        return 'This preview includes active grants or an enabled plugin. Check the source again.';
    }
    const current = installed.find(plugin => plugin.id === id);
    if (!current && !expected) return '';
    if (current?.readOnlyReason) return current.readOnlyReason;
    if (current?.local?.pinned) return 'This version is pinned. Unpin it in Plugins before changing versions.';
    if (!expected && current) return 'This plugin is already installed. Open its installed entry to manage it.';
    if (!current?.local || current.id !== expected?.id || expected.local?.revision !== current.local.revision ||
        current.enabled !== expected.enabled || current.active !== expected.active ||
        Object.entries(current.permissions ?? {}).some(([key, on]) => expected.permissions?.[key] !== on) ||
        Object.keys(current.permissions ?? {}).length !== Object.keys(expected.permissions ?? {}).length) {
        return 'The installation or its grants changed. Reopen the review before continuing.';
    }
    if (current.local.kind !== local.kind || !current.local.version || !local.version || !sameOrigin(current, candidate)) {
        return 'The installed plugin has a different type or source. Check the installed entry.';
    }
    if (current.local.revision === local.revision) return 'This release is already installed.';
    if (current.local.version === local.version) return 'This version has a different checksum from the installed release.';
    return '';
}

import { describe, expect, it } from 'vitest';
import { downloadAction } from './pluginSettingsModel';
import { linkHint, reviewBlocker } from './pluginReviewModel';
import type { PluginStatus } from './runtime';

const release = (version = 'v2', revision = '2', repo = 'org/tools'): PluginStatus => ({
    id: 'local:tool', name: 'Test tool', description: '', enabled: false, active: false, readOnlyReason: '',
    apiVersion: 1, live: true, permissions: { 'wasm.execute': false },
    local: {
        id: 'tool', kind: 'wasm-tool', file: 'tool.wasm', version, revision: revision.repeat(64),
        download: { repository: repo, url: 'https://github.com/' + repo + '/releases/tag/' + version },
    },
});

describe('plugin package review', () => {
    it('distinguishes the automatic release choice from a file or tag without echoing credentials', () => {
        expect(linkHint(' https://github.com/org/tools.git ')).toBe('Latest GitHub release · org/tools');
        expect(linkHint('https://github.com/org/tools/releases/tag/v2')).toBe('GitHub release · org/tools');
        expect(linkHint('https://github.com/org/tools/blob/main/notes.json')).toBe('GitHub file · org/tools');
        expect(linkHint('https://cdn.example/tools.wasm')).toBe('Direct download · cdn.example');
        expect(linkHint('https://secret@host.example/tool.json')).not.toContain('secret');
    });

    it('checks API, identity, digest and disabled defaults without loading the plugin', () => {
        const next = release();
        const check = (changes: Partial<PluginStatus>) => reviewBlocker({ ...next, ...changes }, undefined, []);
        expect(check({})).toBe('');
        expect(check({ apiVersion: 2 })).toMatch(/incompatible/);
        expect(check({ id: 'local:wrong' })).toMatch(/incompatible/);
        expect(check({ permissions: { 'wasm.execute': true } })).toMatch(/active grants/);
        expect(check({ enabled: true })).toMatch(/enabled/);
        expect(check({ local: { ...next.local!, revision: 'abc' } })).toMatch(/SHA-256/);
        expect(check({ readOnlyReason: 'Managed' })).toBe('Managed');
    });

    it('only calls a saved copy a rollback if it is older', () => {
        expect(downloadAction('v1.1.0', 'v1.10.0', true)).toBe('Roll back');
        expect(downloadAction('v1.10.0', 'v1.1.0', true)).toBe('Restore saved copy');
        expect(downloadAction('v1.10.0', 'v1.1.0')).toBe('Update plugin');
        expect(downloadAction('SHA ff', 'SHA 00', true)).toBe('Restore saved copy');
        expect(downloadAction('stable', 'canary')).toBe('Change version');
    });

    it('blocks stale, repeated, pinned and cross-source replacements', () => {
        const current = release('v1', '1');
        const next = release();
        expect(reviewBlocker(next, current, [current])).toBe('');
        expect(reviewBlocker(current, current, [current])).toMatch(/already installed/);
        expect(reviewBlocker(current, undefined, [current])).toMatch(/already installed/);
        expect(reviewBlocker(next, current, [])).toMatch(/changed/);
        expect(reviewBlocker(next, current, [{ ...current, permissions: { 'wasm.execute': true } }])).toMatch(/changed/);
        expect(reviewBlocker(next, current, [{ ...current, local: { ...current.local!, pinned: true } }])).toMatch(/pinned/);
        expect(reviewBlocker(release('v1', '9'), current, [current])).toMatch(/different checksum/);
        expect(reviewBlocker(release('v3', '3', 'other/repo'), current, [current])).toMatch(/source/);
    });
});

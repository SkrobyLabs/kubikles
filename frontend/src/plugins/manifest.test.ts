import { describe, expect, it, vi } from 'vitest';
import scratch from './scratchpad/manifest.json';
import viewer from './cert-viewer/manifest.json';
import { manifestPlugin } from './manifest';
import { loadPluginRuntime, type PluginStatus } from './runtime';
import { pluginCatalog } from './catalog';
import { pluginPages } from './pages';
import { ALL_MENU_ITEMS, getDefaultLayout, reconcileLayout } from '~/constants/menuStructure';
import { matchingPlugins } from './pluginSettingsModel';

const status = (id: string): PluginStatus => ({
    id, name: id, description: '', active: true, enabled: true, apiVersion: 1, live: true, readOnlyReason: '',
});

describe('local manifests', () => {
    const id = 'local:incident-notes';
    const local = {
        id: 'incident-notes', kind: 'text-editor', file: 'notes.json', revision: 'one', languages: ['yaml', 'plaintext'],
    };
    const editor = { ...status(id), name: 'Incident Notes', local, permissions: { 'storage.draft': false } };

    it('only mounts a compatible executable with its own grant and indexes the Git source', async () => {
        const git = { repository: 'toolbox', path: 'tools/name.wasm', commit: 'b'.repeat(40) };
        const tool = {
            ...status('local:resource-name'), name: 'Resource Name', permissions: { 'wasm.execute': true },
            local: { id: 'resource-name', kind: 'wasm-tool', file: 'installed.wasm', revision: 'one', git },
        };
        const runtime = await loadPluginRuntime(async () => [tool], pluginCatalog);
        expect(runtime.errors).toEqual([]);
        const { menu, pages } = pluginPages(runtime.active, runtime.statuses);
        expect(pages.has(tool.id)).toBe(true);
        expect(menu[tool.id]).toMatchObject({ label: tool.name, defaultSection: 'diagnostics' });
        for (const term of [git.repository, git.path, git.commit, 'Run WebAssembly']) {
            expect(matchingPlugins(runtime.statuses, term)).toEqual([tool.id]);
        }
        const invalidOverrides: Partial<PluginStatus>[] = [
            { apiVersion: 2 }, { local: { ...tool.local, revision: '' } },
            { permissions: { 'wasm.execute': false } },
            { permissions: { 'wasm.execute': true, 'storage.draft': true } },
        ];
        for (const invalid of invalidOverrides) {
            const blocked = await loadPluginRuntime(async () => [{ ...tool, ...invalid }], pluginCatalog, runtime);
            expect(blocked.active).toEqual([]);
            expect(blocked.errors).toHaveLength(1);
        }
    });

    it('contributes an editor without editing the catalog or the shared menu', async () => {
        const first = await loadPluginRuntime(async () => [editor], pluginCatalog);
        const enabled = pluginPages(first.active, first.statuses);
        expect(first.errors).toEqual([]);
        expect(enabled.pages.has(id)).toBe(true);
        expect(enabled.menu[id]).toMatchObject({ id, label: editor.name, plugin: id, defaultSection: 'diagnostics' });
        expect(getDefaultLayout(enabled.menu).find(s => s.id === 'diagnostics')?.items).toContain(id);
        expect(reconcileLayout([], [], enabled.menu).sections.find(s => s.id === 'diagnostics')?.items).toContain(id);
        expect(ALL_MENU_ITEMS[id]).toBeUndefined();
        expect(pluginCatalog[id]).toBeUndefined();
        for (const term of ['notes.json', 'local', 'yaml', 'save drafts']) {
            expect(matchingPlugins(first.statuses, term)).toEqual([id]);
        }
        const layout = [{ id: 'mine', title: 'Mine', isCustom: true, items: ['pods', id], itemLabels: { [id]: 'Journal' } }];
        const off = pluginPages([], [{ ...editor, enabled: false, active: false }]);
        const stored = reconcileLayout(layout, [], off.menu).sections;
        expect(off.visibleSections(stored)[0].items).toEqual(['pods']);
        expect(enabled.visibleSections(stored)[0]).toEqual(layout[0]);
        expect(pluginPages([]).available(id)).toBe(false);
    });

    it('preserves the editor during grant changes and drops it for a different revision', async () => {
        const first = await loadPluginRuntime(async () => [editor], pluginCatalog);
        const granted = await loadPluginRuntime(async () => [
            { ...editor, permissions: { 'storage.draft': true } },
        ], pluginCatalog, first);
        expect(granted.active[0]).toBe(first.active[0]);
        const next = await loadPluginRuntime(async () => [
            { ...editor, local: { ...local, revision: 'two', languages: ['json'] } },
        ], pluginCatalog, granted);
        expect(next.active[0]).not.toBe(first.active[0]);
        expect(next.errors).toEqual([]);
    });

    it('rejects malformed wire inputs and reserves core and bundled identities', async () => {
        for (const invalid of [
            { id: 'pods' }, { id: 'scratchpad' }, { id: 'local:other' }, { apiVersion: 2 }, { live: false },
            { local: { ...local, kind: 'handler' } }, { local: { ...local, revision: '' } },
            { local: { ...local, languages: ['weird'] } }, { permissions: { 'browser.sendText': true } },
        ]) {
            const result = await loadPluginRuntime(async () => [{ ...editor, ...invalid }], pluginCatalog);
            expect(result.active).toHaveLength(0);
            expect(result.errors).toHaveLength(1);
            expect(pluginPages(result.active, result.statuses).menu[id]).toBeUndefined();
        }
    });

    it('registers a label rule only with the scanner and makes its field searchable', async () => {
        const rule = {
            ...status('local:usr-team-001'), permissions: { 'workload.labels': true },
            local: { ...local, id: 'USR-TEAM-001', kind: 'issue-rule', file: 'team.yaml', field: '.metadata.labels.team' },
        };
        const loaded = await loadPluginRuntime(async () => [rule], pluginCatalog);
        expect(loaded.errors).toEqual([]);
        expect(loaded.active[0].pages).toBeUndefined();
        expect(pluginPages(loaded.active, loaded.statuses).menu[rule.id]).toBeUndefined();
        expect(matchingPlugins(loaded.statuses, 'labels.team')).toEqual([rule.id]);
        const denied = await loadPluginRuntime(async () => [
            { ...rule, permissions: { 'workload.labels': false } },
        ], pluginCatalog);
        expect(denied.active).toHaveLength(0);
    });
});

describe('manifest contributions', () => {
    it('binds the shipped manifests to their own slots and preserves the page ID', async () => {
        const runtime = await loadPluginRuntime(async () => [status('scratchpad'), status('cert-viewer')], pluginCatalog);
        expect(runtime.errors).toEqual([]);
        const [page, action] = runtime.active;
        expect(page.editorValue).toBeUndefined();
        expect(action.pages).toBeUndefined();
        expect(action.editorValue?.input).toBe('pem-certificates');
        expect(Array.from(pluginPages(runtime.active).pages.keys())).toEqual(['scratchpad']);
        expect(pluginPages([action]).available('scratchpad')).toBe(false);
    });

    it('rejects arbitrary paths, handlers, keys, selectors and capabilities', () => {
        const text = scratch.contribution;
        for (const invalid of [
            { ...scratch, module: 'other.js' },
            { ...scratch, id: '../ai' },
            { ...scratch, api: { min: 1, max: 1, override: true } },
            ...[
                { onLoad: 'read' }, { storageKey: 'kubikles.ai' }, { page: 'pods' },
                { languages: ['unknown'] }, { languages: [] }, { languages: ['json', 'json'] },
                { permissions: ['helm.releases.write'] }, { permissions: ['clipboard.write', 'clipboard.write'] },
            ].map(extra => ({ ...scratch, contribution: { ...text, ...extra } })),
        ]) expect(manifestPlugin('text-editor', invalid)).toBeNull();
        expect(manifestPlugin('text-editor', viewer)).toBeNull();
        expect(manifestPlugin('editor-action', scratch)).toBeNull();
        for (const extra of [{ pattern: '.*' }, { input: 'secret' }, { display: 'html' }]) {
            expect(manifestPlugin('editor-action', {
                ...viewer, contribution: { ...viewer.contribution, ...extra },
            })).toBeNull();
        }
    });

    it('rejects incompatible and mismatched entries before loading their renderer', async () => {
        const future = manifestPlugin('text-editor', { ...scratch, api: { min: 2, max: 3 } })!;
        const load = vi.spyOn(future, 'load');
        const other = manifestPlugin('text-editor', { ...scratch, id: 'other' })!;
        const wrongOwner = vi.spyOn(other, 'load');
        for (const definition of [future, other, null]) {
            const result = await loadPluginRuntime(async () => [status('scratchpad'), status('cert-viewer')],
                { ...pluginCatalog, scratchpad: definition });
            expect(result.active.map(plugin => plugin.id)).toEqual(['cert-viewer']);
            expect(result.errors).toHaveLength(1);
        }
        expect(load).not.toHaveBeenCalled();
        expect(wrongOwner).not.toHaveBeenCalled();
    });
});

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FindingActions, PluginFooter, PluginHost, PluginPanel, PluginProviders } from './PluginHost';
import PluginSettings from './PluginSettings';
import { accessChanges, matchingPlugins, matchesCatalog, permissionInfo, releaseAction } from './pluginSettingsModel';
import type { CatalogItem } from './usePluginManager';
import { bundled, loadPluginRuntime, type PluginStatus, type PluginUI } from './runtime';

const sample: PluginStatus = {
    id: 'sample', name: 'Sample', description: 'First feature',
    apiVersion: 1, live: false, active: true, enabled: true, readOnlyReason: '',
};
const finding = {
    description: 'Image pull failed', ruleID: 'rule', ruleName: 'Check', severity: 'warning',
    resource: { kind: 'Pod', name: 'worker' }, category: 'workloads',
};

describe('bundled plugin UI', () => {
    it('loads only active modules even when a change is pending', async () => {
        const load = vi.fn(async () => ({ default: {} }));
        const runtime = await loadPluginRuntime(async () => [
            { ...sample, enabled: false },
            { ...sample, id: 'other', active: false, name: 'Other' },
        ], { sample: bundled(load), other: bundled(load) });
        expect(load).toHaveBeenCalledOnce();
        expect(runtime.active.map(p => p.id)).toEqual(['sample']);
        const html = renderToStaticMarkup(<PluginHost runtime={runtime}><PluginSettings /></PluginHost>);
        expect(html).toContain('Restart to enable');
        expect(html).toContain('Restart to disable');
    });

    it('leaves the core usable when the bridge fails or status data is invalid', async () => {
        const load = vi.fn();
        for (const get of [
            async () => { throw new Error('offline'); },
            async () => [sample, sample],
            async () => [{ ...sample, active: 'false' } as unknown as PluginStatus],
        ]) {
            const runtime = await loadPluginRuntime(get, { sample: bundled(load) });
            expect(runtime.errors).toHaveLength(1);
            const html = renderToStaticMarkup(
                <PluginHost runtime={runtime}>
                    <PluginProviders>
                        <PluginFooter /><FindingActions finding={finding} /><PluginPanel />Core
                    </PluginProviders>
                </PluginHost>,
            );
            expect(html).toBe('Core');
        }
        expect(load).not.toHaveBeenCalled();
    });

    it('isolates missing modules and composes contributions in host order', async () => {
        const feature: PluginUI = {
            Provider: ({ children }) => <section>{children}</section>,
            Footer: () => <button>Open</button>,
            FindingAction: ({ finding }) => <button>{finding.resource.name}</button>,
        };
        const runtime = await loadPluginRuntime(async () => [
            sample, { ...sample, id: 'missing' }, { ...sample, id: 'broken' }, { ...sample, id: 'last' },
        ], {
            sample: bundled(async () => ({ default: feature })),
            broken: bundled(async () => { throw new Error('unavailable chunk'); }),
            last: bundled(async () => ({ default: { Footer: () => <button>Last</button> } })),
        });
        expect(runtime.errors).toHaveLength(2);
        const html = renderToStaticMarkup(
            <PluginHost runtime={runtime}>
                <PluginProviders>
                    <PluginFooter /><FindingActions finding={finding} />
                </PluginProviders>
            </PluginHost>,
        );
        expect(html).toBe('<section><button>Open</button><button>Last</button><button>worker</button></section>');
    });

    it('explains why a server preference is read-only', async () => {
        const runtime = await loadPluginRuntime(async () => [
            { ...sample, readOnlyReason: 'Managed on the server' },
        ], { sample: bundled(async () => ({ default: {} })) });
        const html = renderToStaticMarkup(<PluginHost runtime={runtime}><PluginSettings /></PluginHost>);
        expect(html).toContain('Managed on the server');
        expect(html).toContain('disabled=""');
    });

    it('shows load errors once beside the affected plugin and counts usable UIs', async () => {
        const runtime = await loadPluginRuntime(async () => [
            sample,
            { ...sample, id: 'missing', name: 'Missing' },
            { ...sample, id: 'unavailable', name: 'Unavailable', active: false, unavailableReason: 'Missing CLI' },
        ], {
            sample: bundled(async () => ({ default: {} })),
            unavailable: bundled(async () => ({ default: {} })),
        });
        const html = renderToStaticMarkup(<PluginHost runtime={runtime}><PluginSettings /></PluginHost>);
        expect(html.match(/No bundled UI for Missing/g)).toHaveLength(1);
        expect(html).toContain('The backend is still active.');
        expect(html).toContain('Missing CLI');
        expect(html).toContain('1 of 3 active');
        expect(html).not.toContain('Restart to enable');
    });

    it('keeps a host failure visible without instructions for unavailable settings', async () => {
        const runtime = await loadPluginRuntime(async () => { throw new Error('offline'); }, {});
        const html = renderToStaticMarkup(<PluginHost runtime={runtime}><PluginSettings /></PluginHost>);
        expect(html).toContain('Could not load the plugin list.');
        expect(html).not.toContain('Select a plugin');
        expect(html).not.toContain('Changes save automatically');
    });

    it('matches descriptions, permission scopes, IDs and disable effects without loading a module', () => {
        const plugins = [sample, {
            ...sample, id: 'flow-timeline', name: 'Flow Timeline', description: 'Review events',
            permissions: { 'timeline.logs': false },
        }];
        expect(matchingPlugins(plugins, ' First FEATURE ')).toEqual(['sample']);
        for (const term of ['flow-timeline', 'Flow Timeline', 'timeline.logs', 'read pod error', 'events only', 'shortcut']) {
            expect(matchingPlugins(plugins, term)).toEqual(['flow-timeline']);
        }
        expect(permissionInfo('future.read')).toEqual({ label: 'future.read', detail: '' });
    });
});

describe('plugin discovery and release review', () => {
    const item: CatalogItem = {
        id: 'local:notes', name: 'Incident Notes', category: 'Incident response', summary: 'Write a handoff.',
        kind: 'text-editor', permissions: ['storage.draft', 'clipboard.write'], latest: '1.10.0',
        releases: [{ version: '1.10.0', file: 'notes.json', notes: 'Adds Markdown.', revision: 'a'.repeat(64) }],
    };
    const current: PluginStatus = {
        ...sample, id: item.id, name: item.name, live: true,
        permissions: { 'storage.draft': true, 'clipboard.write': false },
        local: { id: 'notes', kind: 'text-editor', revision: 'b'.repeat(64), file: 'saved.json', version: '1.9.0', pinned: true },
    };

    it('matches tasks, scopes and provenance before installing and avoids duplicate results after installation', () => {
        for (const term of ['HANDOFF copy', 'Markdown', 'save drafts', 'clipboard.write', 'v1.10.0', 'notes.json', 'aaaaaa']) {
            expect(matchesCatalog(item, term)).toBe(true);
            expect(matchingPlugins([], term, [item])).toEqual([item.id]);
        }
        for (const term of ['Pinned', 'v1.9.0', 'bbbbbb', 'Incident Notes', 'storage.draft']) {
            expect(matchingPlugins([current], term, [item])).toEqual([item.id]);
        }
        expect(matchingPlugins([current], 'handoff labels', [item])).toEqual([]);
    });

    it('finds a download by origin, tag and host without attributing it to the offline catalog', () => {
        const download = {
            url: 'https://github.com/team/ops/releases/tag/v2.0', repository: 'team/ops', tag: 'v2.0',
            deliveryHost: 'assets.example', digestVerified: true,
        };
        const remote = { ...current, local: { ...current.local!, version: download.tag, download } };
        for (const term of ['team/ops', 'github.com', 'assets.example', 'v2.0', 'URL']) {
            expect(matchingPlugins([remote], term)).toEqual([current.id]);
        }
        expect(matchingPlugins([remote], 'Kubikles catalog')).toEqual([]);
    });

    it('labels stable releases in numerical order', () => {
        expect(releaseAction('1.9.0')).toBe('Install plugin');
        expect(releaseAction('1.10.0', '1.9.0')).toBe('Update plugin');
        expect(releaseAction('1.9.0', '1.10.0')).toBe('Roll back');
        expect(releaseAction('2.0.0', '1.10.10')).toBe('Update plugin');
    });

    it('distinguishes an existing disabled grant from a new or removed permission', () => {
        const candidate = { ...current, permissions: { 'storage.draft': false, 'additional.scope': false } };
        const changes = (next: PluginStatus, previous?: PluginStatus) =>
            accessChanges(Object.keys(next.permissions ?? {}), previous).map(({ key, change }) => [key, change]);
        expect(changes(candidate, current)).toEqual([
            ['additional.scope', 'New'], ['clipboard.write', 'Removed'], ['storage.draft', 'Currently allowed'],
        ]);
        expect(changes(current, current)).toEqual([
            ['clipboard.write', 'Currently off'], ['storage.draft', 'Currently allowed'],
        ]);
        expect(changes(current)).toEqual([['clipboard.write', ''], ['storage.draft', '']]);
        expect(changes(sample)).toEqual([]);
    });
});

describe('live plugin changes', () => {
    const page = { ...sample, id: 'page', name: 'Page', live: true };
    const off = { ...page, active: false, enabled: false };

    it('retains running providers and loads a live page only on activation', async () => {
        const provider = vi.fn(async () => ({ default: { Provider: () => null } }));
        const load = vi.fn(async () => ({ default: { pages: { page: () => null } } }));
        const catalog = { sample: bundled(provider), page: bundled(load) };
        const startup = await loadPluginRuntime(async () => [sample, off], catalog);
        expect(load).not.toHaveBeenCalled();
        const pending = { ...sample, enabled: false };
        const enabled = await loadPluginRuntime(async () => [pending, page], catalog, startup);
        expect(enabled.active.map(p => p.id)).toEqual(['sample', 'page']);
        expect(load).toHaveBeenCalledWith(1);
        const disabled = await loadPluginRuntime(async () => [pending, off], catalog, enabled);
        expect(disabled.active).toHaveLength(1);
        expect(disabled.active[0]).toBe(startup.active[0]);
        expect(provider).toHaveBeenCalledOnce();
        expect(load).toHaveBeenCalledOnce();
        await expect(loadPluginRuntime(async () => { throw Error('disk full'); }, catalog, enabled)).rejects.toThrow('disk full');
        expect(enabled.active).toHaveLength(2);
    });

    it('checks both API ranges and the bridge version before importing code', async () => {
        const load = vi.fn(async () => ({ default: {} }));
        const catalog = { page: { api: { min: 1, max: 2 }, load } };
        const runtime = await loadPluginRuntime(async () => [page], catalog);
        expect(runtime.active).toHaveLength(1);
        expect(load).toHaveBeenCalledWith(1);
        load.mockClear();
        for (const [min, max, apiVersion] of [[2, 3, 1], [1, 2, 2], [0, 1, 1], [1, 0, 1], [1, 1.5, 1]]) {
            const result = await loadPluginRuntime(async () => [{ ...page, apiVersion }],
                { page: { api: { min, max }, load } });
            expect(result.active).toHaveLength(0);
            expect(result.statuses[0].uiError).toContain('incompatible');
        }
        expect(load).not.toHaveBeenCalled();
    });

    it('isolates a failing loader and refuses live changes to the provider tree', async () => {
        const runtime = await loadPluginRuntime(async () => [sample, page], {
            sample: bundled(async () => ({ default: {} })),
            page: bundled(async () => ({ default: { Provider: () => null } })),
        });
        expect(runtime.active.map(p => p.id)).toEqual(['sample']);
        expect(runtime.errors[0]).toContain('startup-only');
    });
});

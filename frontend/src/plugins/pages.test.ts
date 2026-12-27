import { describe, expect, it } from 'vitest';
import { getDefaultLayout } from '~/constants/menuStructure';
import helm from './helm';
import { pluginCatalog } from './catalog';
import { pluginPages } from './pages';

const active = { id: 'helm', name: 'Helm', ...helm };

describe('plugin pages', () => {
    it('hides inactive pages and empty groups while keeping core and custom resource views', () => {
        const disabled = pluginPages([]);
        expect(disabled.visibleSections(getDefaultLayout()).some(s => s.id === 'helm')).toBe(false);
        expect(disabled.available('helmreleases')).toBe(false);
        expect(disabled.available('helmrepos')).toBe(false);
        expect(disabled.available('pods')).toBe(true);
        expect(disabled.available('cr:example.io:v1:things:Thing:true')).toBe(true);
    });

    it('restores custom positions and labels after reactivation', () => {
        const layout = [{
            id: 'tools', title: 'Tools', isCustom: true,
            items: ['pods', 'helmrepos', 'jobs'], itemLabels: { helmrepos: 'Charts' },
        }];
        expect(pluginPages([]).visibleSections(layout)[0].items).toEqual(['pods', 'jobs']);
        const enabled = pluginPages([active]);
        expect(enabled.visibleSections(layout)[0].items).toEqual(['pods', 'helmrepos', 'jobs']);
        expect(enabled.visibleSections(layout)[0].itemLabels?.helmrepos).toBe('Charts');
        expect(enabled.pages.get('helmreleases')).toBe(helm.pages.helmreleases);
    });

    it('can activate each diagnostic page independently without changing the saved order', async () => {
        const ids = ['flow-timeline', 'multi-log-viewer', 'resource-diff', 'rbac-checker', 'issue-detector', 'scratchpad', 'embedded-browser'];
        const layout = getDefaultLayout();
        const diagnostics = layout.find(s => s.id === 'diagnostics')!;
        expect(diagnostics.items).toEqual(ids);
        expect(pluginPages([]).visibleSections(layout).some(s => s.id === 'diagnostics')).toBe(false);
        for (const id of ids) {
            expect(pluginPages([]).available(id)).toBe(false);
            const { default: ui } = await pluginCatalog[id]!.load(1);
            const plugin = { id, name: id, ...ui };
            expect([...pluginPages([plugin]).pages.keys()]).toEqual([id]);
            expect(pluginPages([plugin]).keepMounted.has(id)).toBe(id === 'issue-detector');
            const impostor = pluginPages([{ ...plugin, id: 'other' }]);
            expect(impostor.pages.size).toBe(0);
            expect(impostor.keepMounted.size).toBe(0);
            const visible = pluginPages([plugin]).visibleSections(layout).find(s => s.id === 'diagnostics');
            expect(visible?.items).toEqual([id]);
        }
        expect(diagnostics.items).toEqual(ids);
    });

    it('prevents another plugin from claiming Helm or core pages', () => {
        const pages = { ...helm.pages, pods: helm.pages.helmrepos };
        expect(pluginPages([{ ...active, id: 'other', pages }]).pages.size).toBe(0);
    });

    it('keeps Pod Files and cross-cluster Ingress Forwards separate from core lists', async () => {
        const disabled = pluginPages([]);
        expect(disabled.available('ingressforwards')).toBe(false);
        for (const id of ['pods', 'ingresses', 'portforwards']) expect(disabled.available(id)).toBe(true);
        const { default: files } = await pluginCatalog['pod-files']!.load(1);
        const { default: ingress } = await pluginCatalog['ingress-forwarding']!.load(1);
        expect(files.PodFiles).toBeDefined();
        expect(files.pages).toBeUndefined();
        expect(ingress.IngressForwardControls).toBeDefined();
        const enabled = pluginPages([{ id: 'ingress-forwarding', name: 'Ingress Forwarding', ...ingress }]);
        expect(enabled.available('ingressforwards')).toBe(true);
        expect([...enabled.offline]).toEqual(['ingressforwards']);
        expect(pluginPages([{ id: 'other', name: 'Other', ...ingress }]).offline.size).toBe(0);
    });
});

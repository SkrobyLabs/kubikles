import { describe, expect, it } from 'vitest';
import { contextForLink, linkForTarget, type CopyPorts, type CopySnapshot, type LinkIdentityInfo } from './copy';
import type { ElementLike } from './capture';
import { buildLink, parseLink } from './codec';

const el = (attrs: Record<string, string> = {}): ElementLike => ({ getAttribute: n => attrs[n] ?? null, parentElement: null });

const ID: LinkIdentityInfo = { context: 'dev', serverKey: 'a'.repeat(24), clusterKey: 'b'.repeat(24), uid: '3f2c1d4e-5b6a-4c7d-8e9f-0a1b2c3d4e5f', uidStatus: 'ok' };

function setup(over: Partial<CopySnapshot> = {}, identity: LinkIdentityInfo = ID) {
    const asked: string[] = [];
    const ports: CopyPorts = {
        identity: async c => { asked.push(c); return { ...identity, context: c }; },
        isLinkableView: v => v !== 'flow-timeline',
        isNamespacedView: v => v === 'pods' || v === 'deployments',
        kindForView: v => ({ pods: 'Pod', nodes: 'Node', deployments: 'Deployment' } as Record<string, string>)[v],
        viewName: v => `${v} view`,
    };
    const snap: CopySnapshot = {
        currentContext: 'dev', activeView: 'pods', selectedNamespaces: ['web', 'jobs'],
        tabs: [], tabState: {}, detailTab: () => undefined, ...over,
    };
    return { ports, snap, asked };
}

describe('buildLink', () => {
    it('links a row with only the namespace of the row and the sort of its list', async () => {
        const { ports, snap } = setup();
        const list = el({ 'data-link-sort': 'age:desc' });
        const res = await linkForTarget({ kind: 'row', el: el(), row: { name: 'api-0', namespace: 'web', uid: 'u1' }, list }, snap, ports, null, null);
        expect(res).toMatchObject({
            link: {
                target: 'view', view: 'pods', namespaces: ['web'], sort: { key: 'age', direction: 'desc' },
                resource: { kind: 'Pod', name: 'api-0', namespace: 'web', uid: 'u1' },
                cluster: { context: 'dev', serverKey: ID.serverKey, clusterKey: ID.clusterKey, uid: ID.uid },
            },
            warnings: [],
        });
    });

    it('reads the sort of the list before it waits for the cluster identity', async () => {
        const { ports, snap } = setup();
        const attrs: Record<string, string> = { 'data-link-sort': 'age:desc' };
        const list: ElementLike = { getAttribute: n => attrs[n] ?? null, parentElement: null };
        // A header click while the identity is loading must not change the link.
        ports.identity = async c => { attrs['data-link-sort'] = 'name:asc'; return { ...ID, context: c }; };
        const row = await linkForTarget({ kind: 'row', el: el(), row: { name: 'api-0', namespace: 'web' }, list }, snap, ports, null, null);
        expect(row).toMatchObject({ link: { sort: { key: 'age', direction: 'desc' } } });
        attrs['data-link-sort'] = 'age:desc';
        const view = await linkForTarget({ kind: 'list', el: list }, snap, ports, null, null);
        expect(view).toMatchObject({ link: { sort: { key: 'age', direction: 'desc' } } });
    });

    it('leaves namespaces out of a cluster-scoped view', async () => {
        const { ports, snap } = setup({ activeView: 'nodes' });
        const res = await linkForTarget({ kind: 'list', el: el() }, snap, ports, null, null);
        expect('link' in res && res.link.namespaces).toBeFalsy();
    });

    it('refuses a view that a link cannot describe', async () => {
        const { ports, snap } = setup({ activeView: 'flow-timeline' });
        expect(await linkForTarget({ kind: 'main', el: el() }, snap, ports, null, null)).toEqual({ error: expect.stringContaining('cannot link the flow-timeline view') });
    });

    it('refuses a tab without a link target, without saying "yet"', async () => {
        const { ports, snap } = setup({ tabs: [{ id: 'perf' }] });
        const res = await linkForTarget({ kind: 'tab', el: el(), tabId: 'perf' }, snap, ports, null, null);
        expect(res).toEqual({ error: 'Kubikles cannot link this tab. Point at a row or a list instead.' });
    });

    it('links the sibling pod and container a pod logs tab shows', async () => {
        const { ports, snap } = setup({
            tabs: [{ id: 't', context: 'other', linkTarget: { kind: 'Pod', view: 'pods', action: 'logs', namespace: 'web', name: 'api-0' } }],
            tabState: { t: { pod: 'api-1', container: 'sidecar' } },
        });
        const res = await linkForTarget({ kind: 'tab', el: el(), tabId: 't' }, snap, ports, null, null);
        expect(res).toMatchObject({ link: { target: 'tab', action: 'logs', resource: { name: 'api-1' }, container: 'sidecar', cluster: { context: 'other' } } });
    });

    it('links a workload logs tab by the workload only', async () => {
        const { ports, snap } = setup({
            tabs: [{ id: 't', linkTarget: { kind: 'Deployment', view: 'deployments', action: 'logs', namespace: 'web', name: 'api' } }],
            tabState: { t: { pod: 'api-7d9-x', container: 'app' } },
        });
        const res = await linkForTarget({ kind: 'tab', el: el(), tabId: 't' }, snap, ports, null, null);
        expect('link' in res && res.link.resource?.name).toBe('api');
        expect('link' in res && res.link.container).toBeUndefined();
    });

    it('always carries the effective details sub-tab', async () => {
        const { ports, snap } = setup({
            tabs: [{ id: 't', linkTarget: { kind: 'Pod', view: 'pods', action: 'details', name: 'p', namespace: 'web' } }],
            detailTab: () => 'basic',
        });
        const res = await linkForTarget({ kind: 'tab', el: el(), tabId: 't' }, snap, ports, null, null);
        expect('link' in res && res.link.detailTab).toBe('basic');
    });

    it('links a context with the identity of that context', async () => {
        const { ports, snap, asked } = setup();
        const res = await linkForTarget({ kind: 'context', el: el(), context: 'staging' }, snap, ports, null, null);
        expect(asked).toEqual(['staging']);
        expect(res).toMatchObject({ link: { target: 'context', cluster: { context: 'staging' } } });
    });

    it('refuses without a context and on the debug cluster, before any backend call', async () => {
        const none = setup({ currentContext: '' });
        expect(await linkForTarget({ kind: 'main', el: el() }, none.snap, none.ports, null, null)).toEqual({ error: 'Connect to a context first.' });
        const debug = setup({ currentContext: 'debug-cluster' });
        expect(await linkForTarget({ kind: 'main', el: el() }, debug.snap, debug.ports, null, null)).toEqual({ error: expect.stringContaining('debug cluster') });
        expect([...none.asked, ...debug.asked]).toEqual([]);
    });

    it('warns when the link has no cluster ID, with the reason', async () => {
        const { ports, snap } = setup({}, { ...ID, uid: '', uidStatus: 'forbidden' });
        const res = await linkForTarget({ kind: 'main', el: el() }, snap, ports, null, null);
        expect('warnings' in res && res.warnings[0]).toContain('cannot read the kube-system namespace');
        expect('link' in res && res.link.cluster.uid).toBeUndefined();
    });

    it('leaves out a context name with a provider shape, and the link still decodes', async () => {
        expect(contextForLink('arn:aws:eks:eu-west-1:123456789012:cluster/prod')).toBe('');
        expect(contextForLink('arn:aws-cn:eks:cn-north-1:123456789012:cluster/prod')).toBe('');
        expect(contextForLink('gke_my-project_europe-west1_prod')).toBe('');
        expect(contextForLink('prod-eu')).toBe('prod-eu');
        const { ports, snap } = setup({ currentContext: 'arn:aws:eks:eu-west-1:123456789012:cluster/prod' });
        const res = await linkForTarget({ kind: 'main', el: el() }, snap, ports, null, null);
        if (!('link' in res)) throw new Error('no link');
        expect(res.link.cluster.context).toBe('');
        expect(res.warnings.join(' ')).toContain('leaves out the context name');
        const text = buildLink(res.link).text;
        expect(text).not.toContain('123456789012');
        const parsed = parseLink(text);
        expect(parsed.ok && parsed.link.cluster).toMatchObject({ context: '', serverKey: ID.serverKey, uid: ID.uid });
    });
});

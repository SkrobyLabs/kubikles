import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IngressForwardProfile } from '~/hooks/useIngressForwardProfiles';

const harness = vi.hoisted(() => ({
    states: [] as any[], index: 0, supported: true, reason: '', profiles: [] as any[],
    pending: new Set<string>(), pendingStarts: new Set<string>(), pendingStops: new Set<string>(),
    savedRow: { current: null as any }, effects: [] as Array<() => void>, navigation: '', save: vi.fn(),
    start: vi.fn(), stop: vi.fn(), remove: vi.fn(), cleanupDNS: vi.fn(),
    allowed: true, legacyActive: false, stopLegacy: vi.fn(),
}));
vi.mock('~/plugins/PluginHost', () => ({ usePluginPermission: () => harness.allowed }));
vi.mock('~/hooks/useIngressForward', () => ({ useIngressForward: () => ({
    isActive: harness.legacyActive, state: { context: 'cluster-a', status: 'error' }, stop: harness.stopLegacy,
}) }));
vi.mock('react', async original => ({
    ...await original<typeof import('react')>(),
    useRef: () => harness.savedRow,
    useEffect: (effect: () => void) => harness.effects.push(effect),
    useState: (initial: any) => {
        const index = harness.index++;
        if (!(index in harness.states)) harness.states[index] = typeof initial === 'function' ? initial() : initial;
        return [harness.states[index], (value: any) => { harness.states[index] = typeof value === 'function' ? value(harness.states[index]) : value; }];
    },
}));
vi.mock('~/context', () => ({
    useK8s: () => ({ currentContext: 'selected-offline-cluster', contexts: ['cluster-a', 'cluster-b'] }),
    useUI: () => ({
        pendingSearch: harness.navigation,
        consumePendingSearch: () => {
            const search = harness.navigation;
            harness.navigation = '';
            return { search, autoOpen: true };
        },
    }),
}));
vi.mock('~/hooks/useIngressForwardProfiles', () => ({ useIngressForwardProfiles: () => ({
    profiles: harness.profiles, capabilities: { supported: harness.supported, reason: harness.reason || (harness.supported ? '' : 'Requires macOS or Windows.') },
    loading: false, error: '', pending: harness.pending, pendingStarts: harness.pendingStarts, pendingStops: harness.pendingStops,
    save: harness.save, start: harness.start, stop: harness.stop, remove: harness.remove, cleanupDNS: harness.cleanupDNS,
}) }));
import IngressForwardList from './IngressForwardList';

const profile = (id: string, context: string, active = false): IngressForwardProfile => ({
    id, label: context, context, controller: { namespace: 'ingress', name: 'controller', type: 'nginx', httpPort: 80, httpsPort: 443 },
    domains: [`${context}.example.com`], status: active ? 'running' : 'stopped', active, cleanupPending: false,
});
function render() {
    harness.index = 0;
    harness.effects = [];
    const tree = IngressForwardList();
    harness.effects.forEach(effect => effect());
    return tree;
}
function nodes(node: any): any[] {
    if (!node || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [node, ...nodes(node.props?.children)];
}
function action(tree: any, name: string) {
    return nodes(tree).find(node => node.type === 'button' && (node.props['aria-label'] === name || node.props.children === name))!;
}
beforeEach(() => {
    vi.clearAllMocks(); harness.states = []; harness.supported = true; harness.reason = '';
    harness.allowed = true; harness.legacyActive = false;
    harness.navigation = ''; harness.savedRow.current = null;
    harness.save.mockImplementation(async profile => profile);
    harness.pending = new Set(); harness.pendingStarts = new Set(); harness.pendingStops = new Set();
    harness.profiles = [profile('a', 'cluster-a', true), profile('b', 'cluster-b')];
    harness.start.mockResolvedValue(undefined); harness.stop.mockResolvedValue(undefined); harness.remove.mockResolvedValue(undefined);
});
describe('global ingress forwarding management', () => {
    it('keeps Stop and cleanup available after the start grant is revoked', async () => {
        harness.allowed = false;
        expect(action(render(), 'Start cluster-b').props.disabled).toBe(true);
        await action(render(), 'Stop cluster-a').props.onClick();
        expect(harness.stop).toHaveBeenCalledWith('a');
        harness.profiles = [];
        await action(render(), 'Reset local DNS').props.onClick();
        expect(harness.cleanupDNS).toHaveBeenCalled();
        harness.legacyActive = true;
        await action(render(), 'Retry hosts cleanup').props.onClick();
        expect(harness.stopLegacy).toHaveBeenCalled();
    });

    it('shows all clusters even when another context is selected and acts on the row ID', async () => {
        const tree = render();
        expect(nodes(tree).find(node => node.type === 'select')!.props.value).toBe('');
        expect(action(tree, 'Stop cluster-a')).toBeTruthy();
        expect(action(tree, 'Start cluster-b')).toBeTruthy();
        await action(tree, 'Stop cluster-a').props.onClick();
        await action(tree, 'Start cluster-b').props.onClick();
        expect(harness.stop).toHaveBeenCalledWith('a');
        expect(harness.start).toHaveBeenCalledWith('b');
    });
    it('removes the chosen profile without changing or stopping another cluster', async () => {
        action(render(), 'Remove cluster-b').props.onClick();
        await action(render(), 'Remove forward').props.onClick();
        expect(harness.remove).toHaveBeenCalledWith('b');
        expect(harness.stop).not.toHaveBeenCalled();
        expect(action(render(), 'Remove forward')).toBeUndefined();
    });
    it('blocks unsupported starts but permits cleanup and removal', () => {
        harness.supported = false;
        harness.profiles[0] = { ...harness.profiles[0], active: false, status: 'error', cleanupPending: true };
        const tree = render();
        expect(action(tree, 'Start cluster-b').props.disabled).toBe(true);
        expect(action(tree, 'Retry cleanup cluster-a').props.disabled).toBe(false);
        expect(action(tree, 'Retry cleanup cluster-a').props.children).toBe('Retry cleanup');
        expect(action(tree, 'Remove cluster-a').props.disabled).toBe(false);
        expect(JSON.stringify(tree)).toContain('Requires macOS or Windows');
    });
    it('keeps a failed removal visible for retry', async () => {
        harness.remove.mockRejectedValue(new Error('Resolver cleanup failed'));
        action(render(), 'Remove cluster-a').props.onClick();
        await action(render(), 'Remove forward').props.onClick();
        expect(action(render(), 'Remove forward')).toBeTruthy();
        expect(JSON.stringify(render())).toContain('Resolver cleanup failed');
    });
    it('allows DNS recovery only when all clusters are stopped and supported', async () => {
        expect(action(render(), 'Reset local DNS').props.disabled).toBe(true);
        harness.profiles = [profile('a', 'cluster-a')];
        expect(action(render(), 'Reset local DNS').props.disabled).toBe(false);
        await action(render(), 'Reset local DNS').props.onClick();
        expect(harness.cleanupDNS).toHaveBeenCalledTimes(1);
        harness.supported = false;
        expect(action(render(), 'Reset local DNS').props.disabled).toBe(true);
    });
    it('allows cancelling a pending start before a backend status event arrives', async () => {
        harness.pending.add('b'); harness.pendingStarts.add('b');
        const tree = render();
        const cancel = action(tree, 'Cancel cluster-b');
        expect(cancel.props.children).toBe('Cancel');
        expect(cancel.props.disabled).toBe(false);
        expect(action(tree, 'Remove cluster-b').props.disabled).toBe(true);
        await cancel.props.onClick();
        expect(harness.stop).toHaveBeenCalledWith('b');
        harness.pendingStops.add('b');
        expect(action(render(), 'Stopping… cluster-b').props.disabled).toBe(true);
        expect(action(render(), 'Stopping… cluster-b').props.children).toBe('Stopping…');
    });
    it('shows startup problems on supported platforms while keeping DNS recovery available', () => {
        harness.reason = 'Unable to load ingress profiles: invalid configuration.';
        harness.profiles = [];
        const tree = render();
        expect(nodes(tree).find(node => node.props?.role === 'alert')!.props.children).toContain(harness.reason);
        expect(JSON.stringify(tree)).not.toContain('Requires macOS or Windows');
        expect(action(tree, 'Reset local DNS').props.disabled).toBe(false);
    });
    it('searches hidden domains, keeps all clusters in the conflict check and restores filters', () => {
        harness.profiles[1].domains = ['another.example.org', 'apps.example.org', 'api.cluster-a.example.com'];
        const search = nodes(render()).find(node => node.props?.type === 'search');
        search.props.onChange({ target: { value: 'API.CLUSTER-A' } });
        const tree = render();
        expect(action(tree, 'Stop cluster-a')).toBeUndefined();
        expect(action(tree, 'Start cluster-b').props.disabled).toBe(true);
        expect(nodes(tree).find(node => node.type === 'code').props.children).toBe('api.cluster-a.example.com');
        expect(action(tree, 'Start cluster-b').props.title).toContain('cluster-a');
        search.props.onChange({ target: { value: 'zz-nothing' } });
        action(render(), 'Clear filters').props.onClick();
        expect(action(render(), 'Stop cluster-a')).toBeTruthy();
    });
    it('keeps matching filters after save and clears only the filters hiding a saved row', async () => {
        const search = () => nodes(render()).find(node => node.props?.type === 'search').props;
        const cluster = () => nodes(render()).find(node => node.type === 'select').props;
        search().onChange({ target: { value: 'CLUSTER-B' } });
        cluster().onChange({ target: { value: 'cluster-b' } });
        const save = async (saved: IngressForwardProfile) => {
            action(render(), 'Edit cluster-b').props.onClick();
            const dialog = nodes(render()).find(node => node.props?.onSave);
            await dialog.props.onSave(saved);
            dialog.props.onClose();
        };
        await save(harness.profiles[1]);
        expect(search().value).toBe('CLUSTER-B');
        expect(cluster().value).toBe('cluster-b');
        await save(profile('b', 'another-context'));
        expect(search().value).toBe('');
        expect(cluster().value).toBe('');
        expect(harness.start).not.toHaveBeenCalled();
    });
    it('reveals the exact saved profile once after navigating from Ingresses', () => {
        harness.profiles.forEach(p => { p.label = 'Development'; });
        harness.navigation = 'b';
        render();
        const rows = nodes(render()).filter(node => node.type === 'li');
        expect(rows).toHaveLength(2);
        expect(rows[0].ref).toBeNull();
        expect(rows[1].ref).toBe(harness.savedRow);
        const target = { focus: vi.fn(), scrollIntoView: vi.fn() };
        harness.savedRow.current = target;
        render(); render();
        expect(target.focus).toHaveBeenCalledTimes(1);
        expect(target.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
        expect(harness.start).not.toHaveBeenCalled();
    });
    it('prevents starting with an unavailable client but allows recovery', () => {
        harness.reason = 'Kubernetes client is unavailable';
        harness.profiles = [profile('b', 'cluster-b')];
        const tree = render();
        expect(action(tree, 'Start cluster-b').props.disabled).toBe(true);
        expect(action(tree, 'Reset local DNS').props.disabled).toBe(false);
    });
    it('lets an operator cancel a start made from the ingresses view', async () => {
        harness.profiles[1].status = 'starting';
        await action(render(), 'Cancel cluster-b').props.onClick();
        expect(harness.stop).toHaveBeenCalledWith('b');
    });
});

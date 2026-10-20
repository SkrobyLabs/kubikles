import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IngressForwardProfile } from '~/hooks/useIngressForwardProfiles';

const harness = vi.hoisted(() => ({ states: [] as any[], refs: [] as any[], stateIndex: 0, refIndex: 0 }));
const api = vi.hoisted(() => ({ DiscoverIngressForwardProfile: vi.fn() }));
vi.mock('react', async original => ({
    ...await original<typeof import('react')>(),
    useState: (initial: any) => {
        const index = harness.stateIndex++;
        if (!(index in harness.states)) harness.states[index] = typeof initial === 'function' ? initial() : initial;
        return [harness.states[index], (value: any) => { harness.states[index] = typeof value === 'function' ? value(harness.states[index]) : value; }];
    },
    useRef: (initial: any) => harness.refs[harness.refIndex++] ||= { current: initial },
    useEffect: vi.fn(),
}));
vi.mock('wailsjs/go/app/App', () => api);
import IngressForwardProfileDialog, { parseIngressDomains } from './IngressForwardProfileDialog';
const existing: IngressForwardProfile = {
    id: 'a', label: 'A', context: 'cluster-a',
    controller: { namespace: 'ingress', name: 'controller', type: 'nginx', httpPort: 80, httpsPort: 443 },
    domains: ['dev.example.com'], status: 'stopped', active: false, cleanupPending: false,
};
const onSave = vi.fn(); const onClose = vi.fn();
function render(profile: IngressForwardProfile | undefined = existing) {
    harness.stateIndex = 0; harness.refIndex = 0;
    return IngressForwardProfileDialog({ profile, initialContext: 'cluster-b', contexts: ['cluster-a', 'cluster-b'], onSave, onClose });
}
function nodes(node: any): any[] {
    if (!node || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [node, ...nodes(node.props?.children)];
}
function button(tree: any, label: string) { return nodes(tree).find(node => node.type === 'button' && node.props.children === label)!; }
beforeEach(() => {
    vi.clearAllMocks(); harness.states = []; harness.refs = [];
    onSave.mockResolvedValue(existing);
    api.DiscoverIngressForwardProfile.mockResolvedValue({ controller: existing.controller, hostnames: ['app.dev.example.com'], domains: ['example.com'] });
});
describe('ingress forward configuration', () => {
    it('normalizes wildcard suffixes and duplicates without broadening their scope', () => {
        expect(parseIngressDomains('*.DEV.example.com.\ndev.example.com; qa.example.com')).toEqual(['dev.example.com', 'qa.example.com']);
    });
    it('treats discovered domains as suggestions and saves the explicitly selected profile context', async () => {
        await button(render(), 'Discover controller and domains').props.onClick();
        const tree = render();
        expect(nodes(tree).find(node => node.type === 'textarea')!.props.value).toBe('dev.example.com');
        await nodes(tree).find(node => node.type === 'form')!.props.onSubmit({ preventDefault: vi.fn() });
        expect(api.DiscoverIngressForwardProfile).toHaveBeenCalledWith('cluster-a');
        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ id: 'a', context: 'cluster-a', domains: ['dev.example.com'] }));
    });
    it('ignores discovery responses after the user changes the target context', async () => {
        let finish!: (value: unknown) => void;
        api.DiscoverIngressForwardProfile.mockReturnValue(new Promise(resolve => { finish = resolve; }));
        const pending = button(render(), 'Discover controller and domains').props.onClick();
        nodes(render()).find(node => node.type === 'input' && node.props.list)!.props.onChange({ target: { value: 'cluster-b' } });
        finish({ controller: existing.controller, hostnames: ['old.example.com'], domains: ['old.example.com'] });
        await pending;
        const tree = render();
        expect(nodes(tree).find(node => node.type === 'input' && node.props.list)!.props.value).toBe('cluster-b');
        expect(JSON.stringify(tree)).not.toContain('old.example.com');
        expect(button(tree, 'Save forward').props.disabled).toBe(true);
    });
    it('allows manually configured suffixes without discovered ingresses and prevents double saves', async () => {
        api.DiscoverIngressForwardProfile.mockResolvedValue({ controller: existing.controller, hostnames: [], domains: [] });
        await button(render(), 'Discover controller and domains').props.onClick();
        let finish!: (value: unknown) => void;
        onSave.mockReturnValue(new Promise(resolve => { finish = resolve; }));
        const submit = nodes(render()).find(node => node.type === 'form')!.props.onSubmit;
        const pending = submit({ preventDefault: vi.fn() });
        await submit({ preventDefault: vi.fn() });
        expect(onSave).toHaveBeenCalledTimes(1);
        finish(existing); await pending;
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

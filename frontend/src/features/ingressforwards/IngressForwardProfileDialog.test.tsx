import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IngressForwardProfile } from '~/hooks/useIngressForwardProfiles';

const harness = vi.hoisted(() => ({
    states: [] as any[], refs: [] as any[], callbacks: [] as any[], effects: [] as any[],
    stateIndex: 0, refIndex: 0, callbackIndex: 0, effectIndex: 0,
}));
const api = vi.hoisted(() => ({ DiscoverIngressForwardProfile: vi.fn() }));
vi.mock('react', async original => ({
    ...await original<typeof import('react')>(),
    useState: (initial: any) => {
        const index = harness.stateIndex++;
        if (!(index in harness.states)) harness.states[index] = typeof initial === 'function' ? initial() : initial;
        return [harness.states[index], (value: any) => { harness.states[index] = typeof value === 'function' ? value(harness.states[index]) : value; }];
    },
    useRef: (initial: any) => harness.refs[harness.refIndex++] ||= { current: initial },
    useCallback: (callback: any, deps: any[]) => {
        const index = harness.callbackIndex++;
        const previous = harness.callbacks[index];
        if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) harness.callbacks[index] = { callback, deps };
        return harness.callbacks[index].callback;
    },
    useEffect: (effect: () => any, deps: any[]) => {
        const index = harness.effectIndex++;
        const previous = harness.effects[index];
        if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
            harness.effects[index] = { effect, deps, cleanup: previous?.cleanup, pending: true };
        }
    },
}));
vi.mock('wailsjs/go/app/App', () => api);
import IngressForwardProfileDialog from './IngressForwardProfileDialog';
import { parseIngressDomains } from './forwarding';

const existing: IngressForwardProfile = {
    id: 'a', label: 'A', context: 'cluster-a',
    controller: { namespace: 'ingress', name: 'controller', type: 'nginx', httpPort: 80, httpsPort: 443 },
    domains: ['saved.example.com'], status: 'stopped', active: false, cleanupPending: false,
};
const detected = {
    controller: { namespace: 'detected', name: 'traefik', type: 'traefik', httpPort: 8080, httpsPort: 8443 },
    hostnames: ['app.dev.example.com', 'api.dev.example.com'], domains: ['dev.example.com'],
};
const onSave = vi.fn(); const onClose = vi.fn(); const onStart = vi.fn();
function render(profile: IngressForwardProfile | null = existing, profiles: IngressForwardProfile[] = []) {
    harness.stateIndex = 0; harness.refIndex = 0; harness.callbackIndex = 0; harness.effectIndex = 0;
    const tree = IngressForwardProfileDialog({ profile: profile || undefined, profiles, initialContext: 'cluster-b', contexts: ['cluster-a', 'cluster-b'], onSave, onStart, onClose });
    for (const effect of harness.effects) {
        if (effect.pending) { effect.pending = false; effect.cleanup?.(); effect.cleanup = effect.effect(); }
    }
    return tree;
}
function unmount() {
    for (const effect of harness.effects) { effect.cleanup?.(); effect.cleanup = undefined; }
}
async function settle() { for (let i = 0; i < 5; i++) await Promise.resolve(); }
function nodes(node: any): any[] {
    if (!node || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [node, ...nodes(node.props?.children)];
}
function button(tree: any, label: string) { return nodes(tree).find(node => node.type === 'button' && node.props.children === label)!; }
function field(tree: any, label: string) {
    const wrapper = nodes(tree).find(node => node.type === 'label' && node.props.children[0] === label)!;
    return nodes(wrapper).find(node => node.type === 'input' || node.type === 'textarea')!;
}
function change(tree: any, label: string, value: string) { field(tree, label).props.onChange({ target: { value } }); }
function submit(tree: any, start = false) {
    return nodes(tree).find(node => node.type === 'form')!.props.onSubmit({
        preventDefault: vi.fn(), nativeEvent: start ? { submitter: { getAttribute: () => 'start' } } : undefined,
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    harness.states = []; harness.refs = []; harness.callbacks = []; harness.effects = [];
    vi.stubGlobal('document', { activeElement: { focus: vi.fn() } });
    onSave.mockResolvedValue(existing);
    api.DiscoverIngressForwardProfile.mockResolvedValue(detected);
});
afterEach(() => { unmount(); vi.unstubAllGlobals(); });

describe('ingress forward configuration', () => {
    it('normalizes wildcard suffixes and duplicates without broadening their scope', () => {
        expect(parseIngressDomains('*.DEV.example.com.\ndev.example.com; qa.example.com')).toEqual(['dev.example.com', 'qa.example.com']);
    });
    it('automatically fills a new profile from the selected context', async () => {
        const initial = render(null);
        expect(field(initial, 'Label').props.value).toBe('cluster-b');
        expect(api.DiscoverIngressForwardProfile).toHaveBeenCalledWith('cluster-b');
        await settle();
        const tree = render(null);
        expect(field(tree, 'Controller namespace').props.value).toBe('detected');
        expect(field(tree, 'Controller service').props.value).toBe('traefik');
        expect(field(tree, 'HTTP service port').props.value).toBe(8080);
        expect(field(tree, 'HTTPS service port').props.value).toBe(8443);
        expect(field(tree, 'Domain suffixes').props.value).toBe('dev.example.com');
        expect(button(tree, 'Save forward').props.disabled).toBe(false);
        expect(api.DiscoverIngressForwardProfile).toHaveBeenCalledTimes(1);
    });
    it('summarizes the detected service while keeping manual changes visible through discovery', async () => {
        render(null); await settle();
        const fields = () => nodes(render(null)).find(node => node.props?.id === 'ingress-controller-fields').props;
        expect(fields().hidden).toBe(true);
        const expand = button(render(null), 'Edit service and ports');
        expect(expand.props['aria-expanded']).toBe(false);
        expand.props.onClick();
        expect(fields().hidden).toBe(false);
        change(render(null), 'HTTPS service port', '9443');
        await button(render(null), 'Discover controller and domains').props.onClick();
        expect(fields().hidden).toBe(false);
        expect(field(render(null), 'HTTPS service port').props.value).toBe(9443);
    });
    it('does not hide focused manual inputs when automatic discovery completes', async () => {
        let finish!: (value: unknown) => void;
        api.DiscoverIngressForwardProfile.mockReturnValue(new Promise(resolve => { finish = resolve; }));
        const fields = () => nodes(render(null)).find(node => node.props?.id === 'ingress-controller-fields').props;
        fields().onFocus();
        finish(detected); await settle();
        expect(fields().hidden).toBe(false);
        expect(button(render(null), 'Hide service details').props['aria-expanded']).toBe(true);
    });
    it('only starts the saved ID after explicit Save and start', async () => {
        onSave.mockResolvedValue({ ...existing, id: 'new-id' });
        render(null); await settle();
        const tree = render(null);
        const saving = submit(tree, true);
        expect(onStart).not.toHaveBeenCalled();
        await saving;
        expect(onStart).toHaveBeenCalledWith('new-id');
        expect(onClose).toHaveBeenCalledOnce();
    });
    it('preserves inputs and does not start after a failed save', async () => {
        onSave.mockRejectedValueOnce(new Error('DNS suffix is a public suffix'));
        const tree = render();
        await submit(tree, true);
        expect(onStart).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(JSON.stringify(render())).toContain('public suffix');
        expect(field(render(), 'Domain suffixes').props.value).toBe('saved.example.com');
        await submit(render());
        expect(onSave).toHaveBeenCalledTimes(2);
        expect(onStart).not.toHaveBeenCalled();
    });
    it('permits saving a conflicting suffix but prevents starting it', async () => {
        const tree = render(existing, [{ ...existing, id: 'other', active: true, label: 'Production', domains: ['example.com'] }]);
        expect(button(tree, 'Save forward').props.disabled).toBe(false);
        expect(button(tree, 'Save and start')).toBeUndefined();
        expect(JSON.stringify(tree)).toContain('Production');
        await submit(tree, true);
        expect(onSave).not.toHaveBeenCalled();
        await submit(tree);
        expect(onSave).toHaveBeenCalledOnce();
        expect(onStart).not.toHaveBeenCalled();
    });
    it('applies a selected controller as a unit and retains the choice and edits on refresh', async () => {
        api.DiscoverIngressForwardProfile.mockResolvedValue({ ...detected, controllers: [detected.controller, existing.controller] });
        render(null); await settle();
        const choose = nodes(render(null)).find(node => node.props?.['aria-label'] === 'Discovered controllers');
        choose.props.onChange({ target: { value: '1' } });
        expect(field(render(null), 'Controller namespace').props.value).toBe('ingress');
        expect(field(render(null), 'Controller service').props.value).toBe('controller');
        expect(field(render(null), 'HTTP service port').props.value).toBe(80);
        change(render(null), 'HTTPS service port', '9443');
        await button(render(null), 'Discover controller and domains').props.onClick();
        expect(field(render(null), 'Controller service').props.value).toBe('controller');
        expect(field(render(null), 'HTTPS service port').props.value).toBe(9443);
    });
    it('explains missing or invalid ports instead of treating a blank as off', async () => {
        change(render(), 'HTTP service port', '');
        expect(field(render(), 'HTTP service port').props.value).toBe('');
        expect(button(render(), 'Save forward').props.disabled).toBe(true);
        change(render(), 'HTTP service port', '0');
        expect(button(render(), 'Save forward').props.disabled).toBe(false);
        change(render(), 'HTTPS service port', '0');
        expect(JSON.stringify(render())).toContain('Enable HTTP or HTTPS');
        await submit(render());
        expect(onSave).not.toHaveBeenCalled();
    });
    it('counts the apex and nested hosts without including a sibling suffix', async () => {
        api.DiscoverIngressForwardProfile.mockResolvedValue({ ...detected, hostnames: ['dev.example.com', '*.dev.example.com', 'a.b.dev.example.com', 'notdev.example.com'] });
        render(null); await settle();
        const summary = () => nodes(render(null)).find(node => node.type === 'summary').props.children.join('');
        expect(summary()).toBe('3 of 4 discovered hosts covered');
        change(render(null), 'Domain suffixes', 'notdev.example.com');
        expect(summary()).toBe('1 of 4 discovered hosts covered');
    });
    it('prefills the majority suffix even when controller discovery fails', async () => {
        api.DiscoverIngressForwardProfile.mockResolvedValue({
            warning: 'Cannot list services', domains: ['admin.example.org', 'cluster-2.dev.example.com'],
            hostnames: ['admin.example.org', 'catalog.cluster-2.dev.example.com', 'orders.cluster-2.dev.example.com'],
        });
        render(null); await settle();
        const tree = render(null);
        expect(field(tree, 'Domain suffixes').props.value).toBe('cluster-2.dev.example.com');
        expect(nodes(tree).find(node => node.props?.role === 'alert').props.children).toBe('Cannot list services');
        const choices = nodes(tree).filter(node => node.props?.['aria-pressed'] !== undefined);
        expect(choices.map(node => node.props.children.join(''))).toEqual(['✓ cluster-2.dev.example.com · 2 hosts', '+ admin.example.org · 1 host']);
        choices[1].props.onClick();
        expect(field(render(null), 'Domain suffixes').props.value).toBe('cluster-2.dev.example.com\nadmin.example.org');
    });
    it('refreshes discovery-derived defaults without overwriting manual fields', async () => {
        render(null); await settle();
        change(render(null), 'Controller namespace', 'my-namespace');
        api.DiscoverIngressForwardProfile.mockResolvedValue({
            ...detected, controller: { ...detected.controller, name: 'replacement', httpPort: 8000 }, domains: ['new.example.com'],
        });
        await button(render(null), 'Discover controller and domains').props.onClick();
        const tree = render(null);
        expect(field(tree, 'Controller namespace').props.value).toBe('my-namespace');
        expect(field(tree, 'Controller service').props.value).toBe('replacement');
        expect(field(tree, 'HTTP service port').props.value).toBe(8000);
        expect(field(tree, 'Domain suffixes').props.value).toBe('new.example.com');
    });
    it('preserves typing in individual fields while automatic discovery is pending', async () => {
        let finish!: (value: unknown) => void;
        api.DiscoverIngressForwardProfile.mockReturnValue(new Promise(resolve => { finish = resolve; }));
        render(null);
        change(render(null), 'Label', 'V');
        change(render(null), 'Controller namespace', 'custom');
        change(render(null), 'HTTP service port', '9000');
        change(render(null), 'Domain suffixes', 'manual.example.com');
        finish(detected); await settle();
        const tree = render(null);
        expect(field(tree, 'Label').props.value).toBe('V');
        expect(field(tree, 'Controller namespace').props.value).toBe('custom');
        expect(field(tree, 'HTTP service port').props.value).toBe(9000);
        expect(field(tree, 'Domain suffixes').props.value).toBe('manual.example.com');
        expect(field(tree, 'Controller service').props.value).toBe('traefik');
        expect(field(tree, 'HTTPS service port').props.value).toBe(8443);
        expect(JSON.stringify(tree)).toContain('dev.example.com');
    });
    it('clears old discovered defaults and discovers a newly selected known context', async () => {
        render(null); await settle();
        change(render(null), 'Controller namespace', 'manual-namespace');
        let finish!: (value: unknown) => void;
        api.DiscoverIngressForwardProfile.mockReturnValue(new Promise(resolve => { finish = resolve; }));
        change(render(null), 'Kubernetes context', 'cluster-a');
        const changed = render(null);
        expect(api.DiscoverIngressForwardProfile).toHaveBeenLastCalledWith('cluster-a');
        expect(field(changed, 'Label').props.value).toBe('cluster-a');
        expect(field(changed, 'Controller namespace').props.value).toBe('manual-namespace');
        expect(field(changed, 'Controller service').props.value).toBe('');
        expect(field(changed, 'Domain suffixes').props.value).toBe('');
        expect(field(changed, 'HTTPS service port').props.value).toBe(443);
        finish({ ...detected, domains: ['cluster-a.example.com'] }); await settle();
        expect(field(render(null), 'Domain suffixes').props.value).toBe('cluster-a.example.com');
        change(render(null), 'Label', 'Custom label');
        change(render(null), 'Domain suffixes', 'custom.example.com');
        change(render(null), 'Kubernetes context', 'manually-entered-context');
        const manual = render(null);
        expect(field(manual, 'Label').props.value).toBe('Custom label');
        expect(field(manual, 'Domain suffixes').props.value).toBe('custom.example.com');
        expect(api.DiscoverIngressForwardProfile).toHaveBeenCalledTimes(2);
    });
    it('ignores old-context responses even when they arrive after the new result', async () => {
        const finish: Record<string, (value: unknown) => void> = {};
        api.DiscoverIngressForwardProfile.mockImplementation((context: string) => new Promise(resolve => { finish[context] = resolve; }));
        render(null);
        change(render(null), 'Kubernetes context', 'cluster-a'); render(null);
        finish['cluster-a']({ ...detected, domains: ['current.example.com'] }); await settle();
        finish['cluster-b']({ controller: existing.controller, hostnames: ['old.example.com'], domains: ['old.example.com'] }); await settle();
        const tree = render(null);
        expect(field(tree, 'Kubernetes context').props.value).toBe('cluster-a');
        expect(field(tree, 'Domain suffixes').props.value).toBe('current.example.com');
        expect(field(tree, 'Controller service').props.value).toBe('traefik');
        expect(JSON.stringify(tree)).not.toContain('old.example.com');
    });
    it('keeps saved profiles unchanged and does not discover automatically in edit mode', async () => {
        const initial = render();
        expect(api.DiscoverIngressForwardProfile).not.toHaveBeenCalled();
        await button(initial, 'Discover controller and domains').props.onClick();
        const tree = render();
        expect(field(tree, 'Label').props.value).toBe('A');
        expect(field(tree, 'Controller service').props.value).toBe('controller');
        expect(field(tree, 'HTTP service port').props.value).toBe(80);
        expect(field(tree, 'Domain suffixes').props.value).toBe('saved.example.com');
        await submit(tree);
        expect(api.DiscoverIngressForwardProfile).toHaveBeenCalledWith('cluster-a');
        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ id: 'a', context: 'cluster-a', controller: existing.controller, domains: existing.domains }));
    });
    it.each(['cancel', 'unmount'])('ignores discovery after %s', async action => {
        let finish!: (value: unknown) => void;
        api.DiscoverIngressForwardProfile.mockReturnValue(new Promise(resolve => { finish = resolve; }));
        render(null);
        if (action === 'cancel') button(render(null), 'Cancel').props.onClick();
        else unmount();
        const before = JSON.stringify(harness.states);
        finish(detected); await settle();
        expect(JSON.stringify(harness.states)).toBe(before);
    });
    it('saves a manually completed form during discovery and prevents duplicate saves', async () => {
        let finishDiscovery!: (value: unknown) => void;
        let finishSave!: (value: unknown) => void;
        api.DiscoverIngressForwardProfile.mockReturnValue(new Promise(resolve => { finishDiscovery = resolve; }));
        onSave.mockReturnValue(new Promise(resolve => { finishSave = resolve; }));
        render(null);
        change(render(null), 'Controller namespace', 'manual');
        change(render(null), 'Controller service', 'manual-service');
        change(render(null), 'Domain suffixes', 'manual.example.com');
        const tree = render(null);
        expect(button(tree, 'Save forward').props.disabled).toBe(false);
        const saving = submit(tree);
        await submit(tree);
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
            label: 'cluster-b', context: 'cluster-b', domains: ['manual.example.com'],
            controller: expect.objectContaining({ namespace: 'manual', name: 'manual-service', httpPort: 80, httpsPort: 443 }),
        }));
        finishDiscovery(detected); await settle();
        expect(field(render(null), 'HTTP service port').props.value).toBe(80);
        finishSave(existing); await saving;
        expect(onClose).toHaveBeenCalledTimes(1);
    });
    it('disables native text correction on the form and every field, including the label', () => {
        const inputs = nodes(render()).filter(node => ['input', 'textarea', 'form'].includes(node.type));
        expect(inputs.length).toBe(8);
        for (const input of inputs) {
            expect(input.props).toMatchObject({ autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, autoComplete: 'off' });
        }
    });
});

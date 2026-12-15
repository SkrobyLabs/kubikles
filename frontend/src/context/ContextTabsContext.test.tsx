import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
    states: [] as any[], refs: [] as any[], effects: [] as Array<() => any>,
    stateIndex: 0, refIndex: 0,
}));
const env = vi.hoisted(() => ({
    currentContext: '',
    activeView: 'pods',
    switchOk: true,
    switchContext: null as any,
}));
vi.mock('react', async importOriginal => ({
    ...await importOriginal<typeof import('react')>(),
    useState: (initial: any) => {
        const index = harness.stateIndex++;
        if (!(index in harness.states)) harness.states[index] = typeof initial === 'function' ? initial() : initial;
        return [harness.states[index], (next: any) => {
            harness.states[index] = typeof next === 'function' ? next(harness.states[index]) : next;
        }];
    },
    useRef: (initial: any) => harness.refs[harness.refIndex++] ||= { current: initial },
    useCallback: (callback: any) => callback,
    useMemo: (factory: any) => factory(),
    useEffect: (effect: () => any) => harness.effects.push(effect),
}));
vi.mock('./K8sContext', () => ({
    useK8s: () => ({ currentContext: env.currentContext }),
    useK8sActions: () => ({ switchContext: env.switchContext }),
}));
vi.mock('./UIContext', () => ({
    useUI: () => ({ activeView: env.activeView, setActiveView: (view: string) => { env.activeView = view; } }),
}));
import { ContextTabsProvider } from './ContextTabsContext';

// Render until the state is stable (effects update state, as React would re-render).
function render() {
    let value: any;
    for (let i = 0; i < 5; i++) {
        harness.stateIndex = 0;
        harness.refIndex = 0;
        harness.effects = [];
        value = (ContextTabsProvider({ children: null }) as any).props.value;
        harness.effects.forEach(effect => effect());
    }
    return value;
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const summary = (value: any) => value.tabs.map((t: any) => `${t.id === value.activeTabId ? '*' : ''}${t.context}:${t.view}`);

describe('ContextTabsProvider', () => {
    beforeEach(() => {
        harness.states = [];
        harness.refs = [];
        env.currentContext = 'prod';
        env.activeView = 'pods';
        env.switchOk = true;
        env.switchContext = vi.fn(async (ctx: string) => {
            if (!env.switchOk) return { ok: false, error: 'boom' };
            env.currentContext = ctx;
            return { ok: true };
        });
    });

    it('starts with one tab for the current context and view, without colours', () => {
        const value = render();
        expect(summary(value)).toEqual(['*prod:pods']);
        expect(value.isMulti).toBe(false);
        expect(value.colorOf('prod')).toBeNull();
    });

    it('a plain selection changes the active tab context', async () => {
        render().selectContext('dev', false);
        await flush();
        const value = render();
        expect(summary(value)).toEqual(['*dev:pods']);
        expect(env.switchContext).toHaveBeenCalledWith('dev');
    });

    it('an add selection opens and activates a new tab with the current view, and colours show', async () => {
        render().selectContext('dev', true);
        await flush();
        const value = render();
        expect(summary(value)).toEqual(['prod:pods', '*dev:pods']);
        expect(value.isMulti).toBe(true);
        expect(value.colorOf('dev')).toMatch(/^#/);
    });

    it('selecting an open context activates its tab and restores its view, without a duplicate', async () => {
        render().selectContext('dev', true);
        await flush();
        env.activeView = 'deployments';
        render().selectContext('prod', true);
        await flush();
        let value = render();
        expect(summary(value)).toEqual(['*prod:pods', 'dev:deployments']);
        expect(env.activeView).toBe('pods');

        value.selectContext('dev', false);
        await flush();
        value = render();
        expect(summary(value)).toEqual(['prod:pods', '*dev:deployments']);
        expect(env.activeView).toBe('deployments');
        expect(env.currentContext).toBe('dev');
    });

    it('closing the active tab activates the left neighbour, else the right one', async () => {
        render().selectContext('dev', true);
        await flush();
        render().selectContext('test', true);
        await flush();
        let value = render();
        value.closeTab(value.tabs[2].id);
        await flush();
        value = render();
        expect(summary(value)).toEqual(['prod:pods', '*dev:pods']);
        expect(env.currentContext).toBe('dev');

        value.activateTab(value.tabs[0].id);
        await flush();
        value = render();
        value.closeTab(value.tabs[0].id);
        await flush();
        value = render();
        expect(summary(value)).toEqual(['*dev:pods']);
        expect(value.isMulti).toBe(false);
        expect(value.colorOf('dev')).toBeNull();
    });

    it('removes the new tab when the switch fails', async () => {
        env.switchOk = false;
        render().selectContext('dev', true);
        await flush();
        expect(summary(render())).toEqual(['*prod:pods']);
    });

    it('a switch made elsewhere to an open context activates its tab', async () => {
        render().selectContext('dev', true);
        await flush();
        render();
        env.currentContext = 'prod';
        expect(summary(render())).toEqual(['*prod:pods', 'dev:pods']);
    });
});

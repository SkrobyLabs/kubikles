import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
    states: [] as any[], refs: [] as any[], effects: [] as Array<() => any>,
    stateIndex: 0, refIndex: 0,
}));
const env = vi.hoisted(() => ({
    currentContext: '',
    activeView: 'pods',
    switchOk: true,
    switchContext: null as any,
    notify: vi.fn(),
    events: new Map<string, (...args: any[]) => void>(),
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
    useK8s: () => ({ currentContext: env.currentContext, contexts: ['prod', 'dev', 'test'] }),
    useK8sActions: () => ({ switchContext: env.switchContext }),
}));
vi.mock('./NotificationContext', () => ({ useNotification: () => ({ addNotification: env.notify }) }));
vi.mock('wailsjs/runtime/runtime', () => ({
    EventsOn: (name: string, listener: (...args: any[]) => void) => {
        env.events.set(name, listener);
        return () => env.events.delete(name);
    },
}));
vi.mock('./UIContext', () => ({
    useUI: () => ({ activeView: env.activeView, setActiveView: (view: string) => { env.activeView = view; } }),
}));
import { ContextTabsProvider } from './ContextTabsContext';

// Render until the state is stable (effects update state, as React would re-render).
function render(restore = false) {
    let value: any;
    for (let i = 0; i < 5; i++) {
        harness.stateIndex = 0;
        harness.refIndex = 0;
        harness.effects = [];
        value = (ContextTabsProvider({ children: null, restore }) as any).props.value;
        harness.effects.forEach(effect => effect());
    }
    return value;
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const summary = (value: any) => value.tabs.map((t: any) => `${t.id === value.activeTabId ? '*' : ''}${t.context}:${t.view}`);

describe('ContextTabsProvider', () => {
    afterEach(() => vi.unstubAllGlobals());
    beforeEach(() => {
        env.events.clear();
        env.notify.mockClear();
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

    function desktop(tab?: { context: string; view: string }) {
        const windows = {
            List: vi.fn().mockResolvedValue([]),
            Open: vi.fn(async data => env.events.get('context-window:opened')!(data)),
            Redock: vi.fn(async (context: string) => env.events.get('context-window:closed')?.({ context, view: env.activeView }, true)),
        };
        vi.stubGlobal('window', { kubikles: { tab, windows } });
        return windows;
    }

    it('keeps one docked tab and provides no native actions in a browser', async () => {
        expect(render().openWindow).toBeUndefined();
        expect(render().redock).toBeUndefined();
        const windows = desktop();
        await render().openWindow('prod');
        expect(windows.Open).not.toHaveBeenCalled();
    });

    it('moves the active tab and restores its new view at the original position on redock', async () => {
        const windows = desktop();
        render().selectContext('dev', true);
        await flush();
        env.activeView = 'jobs';
        await render().openWindow('dev');
        expect(windows.Open).toHaveBeenCalledWith({ context: 'dev', view: 'jobs' });
        expect(summary(render())).toEqual(['*prod:pods']);
        expect(render().isMulti).toBe(false);
        render().selectContext('test', true);
        await flush();
        expect(render().allTabs.map((t: any) => t.context)).toEqual(['prod', 'dev', 'test']);
        env.events.get('context-window:closed')!({ context: 'dev', view: 'deployments' }, true);
        await flush();
        expect(summary(render())).toEqual(['prod:pods', '*dev:deployments', 'test:pods']);
        expect(render().detachedTabs).toEqual([]);
    });

    it('selecting a detached context focuses its window and native close returns a background tab', async () => {
        const windows = desktop();
        await render().openWindow('dev');
        expect(summary(render())).toEqual(['*prod:pods']);
        render().selectContext('dev', true);
        await flush();
        expect(windows.Open).toHaveBeenCalledTimes(2);
        expect(env.switchContext).not.toHaveBeenCalled();
        env.events.get('context-window:closed')!({ context: 'dev', view: 'services' }, false);
        expect(summary(render())).toEqual(['*prod:pods', 'dev:services']);
        await render().openWindow('dev');
        expect(summary(render())).toEqual(['*prod:pods']);
        expect(env.switchContext).not.toHaveBeenCalled();
    });

    it('keeps the active tab when a window cannot open or its neighbour cannot activate', async () => {
        const windows = desktop();
        render().selectContext('dev', true);
        await flush();
        env.activeView = 'nodes';
        windows.Open.mockRejectedValueOnce(new Error('invalid config'));
        await render().openWindow('dev');
        expect(summary(render())).toEqual(['prod:pods', '*dev:nodes']);
        expect(env.notify).toHaveBeenCalledWith(expect.objectContaining({ message: 'invalid config' }));
        env.switchOk = false;
        await render().openWindow('dev');
        expect(windows.Redock).toHaveBeenCalledWith('dev');
        expect(summary(render())).toEqual(['prod:pods', '*dev:nodes']);
    });

    it('keeps a returning tab in the background if it cannot be activated', async () => {
        desktop();
        await render().openWindow('dev');
        env.switchOk = false;
        env.events.get('context-window:closed')!({ context: 'dev', view: 'jobs' }, true);
        await flush();
        expect(summary(render())).toEqual(['*prod:pods', 'dev:jobs']);
        expect(env.notify).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('could not switch') }));
    });

    it('keeps detached tabs out of neighbour selection and recovers them on main-window reload', async () => {
        const windows = desktop();
        windows.List.mockResolvedValue([{ context: 'dev', view: 'jobs' }]);
        vi.stubGlobal('localStorage', {
            getItem: () => JSON.stringify([{ context: 'prod', view: 'pods' }, { context: 'dev', view: 'pods' }, { context: 'test', view: 'nodes' }]),
            setItem: vi.fn(),
        });
        render(true);
        await flush();
        const value = render(true);
        expect(summary(value)).toEqual(['*prod:pods', 'test:nodes']);
        value.closeTab(value.activeTabId);
        await flush();
        expect(summary(render(true))).toEqual(['*test:nodes']);
        expect(env.switchContext).toHaveBeenCalledWith('test');
    });

    it('detached windows never restore or replace the main startup tabs', () => {
        const windows = desktop({ context: 'prod', view: 'pods' });
        const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
        vi.stubGlobal('localStorage', storage);
        const value = render(true);
        expect(value.openWindow).toBeUndefined();
        value.selectContext('dev', true);
        expect(summary(render())).toEqual(['*prod:pods']);
        expect(env.switchContext).not.toHaveBeenCalled();
        expect(storage.getItem).not.toHaveBeenCalled();
        expect(storage.setItem).not.toHaveBeenCalled();
        expect(storage.removeItem).not.toHaveBeenCalled();
        value.redock('prod');
        expect(windows.Redock).toHaveBeenCalledWith('prod');
    });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
    states: [] as any[], refs: [] as any[], effects: [] as Array<() => any>,
    stateIndex: 0, refIndex: 0,
}));
const api = vi.hoisted(() => ({
    ListContexts: vi.fn(), GetCurrentContext: vi.fn(),
    SwitchContext: vi.fn(), ListNamespacesForContext: vi.fn(), StartAutoStartPortForwards: vi.fn().mockResolvedValue(undefined), SubscribeResourceWatcher: vi.fn(), UnsubscribeWatcher: vi.fn(),
}));
const events = vi.hoisted(() => new Map<string, (event: any) => void>());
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
vi.mock('wailsjs/go/app/App', () => api);
vi.mock('wailsjs/runtime/runtime', () => ({ EventsOn: (name: string, callback: any) => {
    events.set(name, callback);
    return () => events.delete(name);
} }));
vi.mock('./NotificationContext', () => ({ useNotification: () => ({ addNotification: vi.fn() }) }));
vi.mock('../utils/Logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { K8sProvider } from './K8sContext';

function render(chooseOnLaunch = false) {
    harness.stateIndex = 0;
    harness.refIndex = 0;
    harness.effects = [];
    return (K8sProvider({ children: null, chooseOnLaunch }) as any).props.value;
}
function effectContaining(text: string) {
    return harness.effects.find(effect => effect.toString().includes(text))!();
}

beforeEach(() => {
    vi.clearAllMocks();
    events.clear();
    harness.states = [];
    harness.refs = [];
    vi.stubGlobal('window', {}); // Browser/server mode has no Wails runtime.
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    render();
    harness.states[1] = 'cluster-a';
    harness.states[8] = false; // Connected.
    harness.refs[0].current = 'cluster-a';
    api.ListNamespacesForContext.mockResolvedValue([{ metadata: { name: 'default' } }]);
    api.SubscribeResourceWatcher.mockResolvedValue('namespace-watch');
    api.UnsubscribeWatcher.mockResolvedValue(undefined);
    api.SwitchContext.mockResolvedValue(undefined);
});

afterEach(() => vi.unstubAllGlobals());

describe('namespace selector freshness', () => {
    it('refreshes the requested context and includes newly created namespaces on the next open', async () => {
        const value = render();
        await value.refreshNamespaces();
        api.ListNamespacesForContext.mockResolvedValue([{ metadata: { name: 'default' } }, { metadata: { name: 'new' } }]);
        await value.refreshNamespaces();
        expect(api.ListNamespacesForContext).toHaveBeenLastCalledWith('cluster-a');
        expect(render().namespaces).toEqual(['', 'default', 'new']);
    });

    it('ignores a list response after switching contexts', async () => {
        let finish!: (value: any) => void;
        api.ListNamespacesForContext.mockReturnValue(new Promise(resolve => { finish = resolve; }));
        const pending = render().refreshNamespaces();
        harness.refs[0].current = 'cluster-b';
        finish([{ metadata: { name: 'old-cluster' } }]);
        await pending;
        expect(render().namespaces).toEqual([]);
    });

    it('subscribes in server mode and applies single and batched events', async () => {
        render();
        const cleanup = effectContaining('resource-events-batch');
        await Promise.resolve();
        expect(api.SubscribeResourceWatcher).toHaveBeenCalledWith('namespaces', '');
        events.get('resource-event')!({ resourceType: 'namespaces', type: 'ADDED', context: 'cluster-a', resource: { metadata: { name: 'new' } } });
        expect(render().namespaces).toEqual(['', 'new']);
        events.get('resource-events-batch')!([
            { resourceType: 'namespaces', type: 'ADDED', context: 'cluster-b', resource: 'stale' },
            { resourceType: 'namespaces', type: 'DELETED', context: 'cluster-a', resource: 'new' },
        ]);
        expect(render().namespaces).toEqual(['']);
        cleanup();
        expect(api.UnsubscribeWatcher).toHaveBeenCalledWith('namespace-watch');
    });

    it('reloads namespace options after watcher reconnection', async () => {
        vi.useFakeTimers();
        try {
            render();
            const cleanup = effectContaining('watcher-error');
            const status = events.get('watcher-status')!;
            status({ resourceType: 'namespaces', status: 'reconnecting', context: 'cluster-a' });
            status({ resourceType: 'namespaces', status: 'connected', context: 'cluster-a' });
            await vi.advanceTimersByTimeAsync(500);
            render();
            effectContaining('namespaceReconcileTokenRef.current');
            await Promise.resolve();
            expect(api.ListNamespacesForContext).toHaveBeenCalledWith('cluster-a');
            expect(render().namespaces).toEqual(['', 'default']);
            cleanup();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('initial namespace loading', () => {
    it('loads a detached context without the startup picker or the main window’s last context', async () => {
        vi.stubGlobal('window', { kubikles: { tab: { context: 'cluster-b', view: 'pods' } } });
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => key === 'kubikles_last_context' ? 'cluster-a' :
                key === 'kubikles_state_cluster-b' ? JSON.stringify({ namespaces: ['default'] }) : null,
            setItem: vi.fn(),
        });
        harness.states[1] = '';
        harness.refs[0].current = '';
        api.ListContexts.mockResolvedValue(['cluster-a', 'cluster-b']);
        api.GetCurrentContext.mockResolvedValue('cluster-b');
        await render(true).refreshContexts();
        expect(render(true).currentContext).toBe('cluster-b');
        expect(render(true).selectedNamespaces).toEqual(['default']);
        expect(await render(true).switchContext('cluster-a')).toMatchObject({ ok: false });
        expect(api.SwitchContext).not.toHaveBeenCalled();
        expect(localStorage.setItem).not.toHaveBeenCalled();
    });

    it('does not replace a returning tab’s namespace selection before the list loads', async () => {
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => key === 'kubikles_state_cluster-a' ? JSON.stringify({ namespaces: ['default'] }) : null,
            setItem: vi.fn(),
        });
        render();
        effectContaining('saveContextState');
        expect(localStorage.setItem).not.toHaveBeenCalled();
        const cleanup = effectContaining('loadNamespacesAndRestoreState');
        for (let i = 0; i < 12; i++) await Promise.resolve();
        expect(render().selectedNamespaces).toEqual(['default']);
        effectContaining('saveContextState');
        expect(localStorage.setItem).toHaveBeenCalledWith('kubikles_state_cluster-a', JSON.stringify({ namespaces: ['default'] }));
        cleanup();
    });

    it('starts the namespace request directly and keeps loading visible until completion', async () => {
        let finish!: (value: any) => void;
        api.ListNamespacesForContext.mockReturnValue(new Promise(resolve => { finish = resolve; }));
        render();
        const cleanup = effectContaining('loadNamespacesAndRestoreState');
        expect(api.ListNamespacesForContext).toHaveBeenCalledWith('cluster-a');
        expect(api.StartAutoStartPortForwards).not.toHaveBeenCalled();
        finish([{ metadata: { name: 'default' } }]);
        for (let i = 0; i < 12; i++) await Promise.resolve();
        expect(render().namespaces).toEqual(['', 'default']);
        expect(api.StartAutoStartPortForwards).toHaveBeenCalledWith('cluster-a');
        cleanup();
    });
    it('does not auto-start forwards after a namespace request fails', async () => {
        api.ListNamespacesForContext.mockRejectedValue(new Error('connection refused'));
        render();
        const cleanup = effectContaining('loadNamespacesAndRestoreState');
        for (let i = 0; i < 12; i++) await Promise.resolve();
        expect(render().connectionError).toBeTruthy();
        expect(api.StartAutoStartPortForwards).not.toHaveBeenCalled();
        cleanup();
    });
});


describe('non-empty namespace selection', () => {
    it('defaults to all namespaces and treats clearing selection as all', () => {
        expect(render().selectedNamespaces).toEqual(['*']);
        render().setSelectedNamespaces(['default']);
        expect(render().selectedNamespaces).toEqual(['default']);
        render().setSelectedNamespaces([]);
        expect(render().selectedNamespaces).toEqual(['*']);
    });

    it('selects all immediately after switching contexts', async () => {
        render().setSelectedNamespaces(['old-namespace']);
        await render().switchContext('cluster-b');
        expect(render().currentContext).toBe('cluster-b');
        expect(render().selectedNamespaces).toEqual(['*']);
    });

    it.each([
        [null, ['*']],
        [[], ['*']],
        [['removed'], ['*']],
        [['default', 'removed'], ['default']],
        [['default'], ['default']],
        [['*'], ['*']],
    ])('restores saved selection %j with a valid fallback', async (saved, expected) => {
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => key === 'kubikles_state_cluster-b' && saved !== null
                ? JSON.stringify({ namespaces: saved }) : null,
            setItem: vi.fn(),
        });
        await render().switchContext('cluster-b');
        render();
        const cleanup = effectContaining('loadNamespacesAndRestoreState');
        for (let i = 0; i < 12; i++) await Promise.resolve();
        expect(render().selectedNamespaces).toEqual(expected);
        cleanup();
    });

    it('falls back to all when a refresh removes the last selected namespace', async () => {
        render().setSelectedNamespaces(['removed']);
        await render().refreshNamespaces();
        expect(render().selectedNamespaces).toEqual(['*']);
    });

    it('falls back to all when the watcher deletes the last selected namespace', async () => {
        await render().refreshNamespaces();
        render().setSelectedNamespaces(['default']);
        render();
        const cleanup = effectContaining('resource-events-batch');
        await Promise.resolve();
        events.get('resource-event')!({ resourceType: 'namespaces', type: 'DELETED', context: 'cluster-a', resource: 'default' });
        expect(render().selectedNamespaces).toEqual(['*']);
        cleanup();
    });
});

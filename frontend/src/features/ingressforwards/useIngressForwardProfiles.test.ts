import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
    states: [] as any[], refs: [] as any[], effects: [] as Array<() => any>, stateIndex: 0, refIndex: 0,
}));
const api = vi.hoisted(() => ({
    GetIngressForwardCapabilities: vi.fn(), ListIngressForwardProfiles: vi.fn(), SaveIngressForwardProfile: vi.fn(),
    StartIngressForwardProfile: vi.fn(), StopIngressForwardProfile: vi.fn(), RemoveIngressForwardProfile: vi.fn(),
    CleanupIngressForwardDNS: vi.fn(),
}));
const events = vi.hoisted(() => new Map<string, () => void>());
vi.mock('react', async original => ({
    ...await original<typeof import('react')>(),
    useState: (initial: any) => {
        const index = harness.stateIndex++;
        if (!(index in harness.states)) harness.states[index] = typeof initial === 'function' ? initial() : initial;
        return [harness.states[index], (next: any) => { harness.states[index] = typeof next === 'function' ? next(harness.states[index]) : next; }];
    },
    useRef: (initial: any) => harness.refs[harness.refIndex++] ||= { current: initial },
    useCallback: (callback: any) => callback,
    useEffect: (effect: () => any) => harness.effects.push(effect),
}));
vi.mock('wailsjs/go/app/App', () => api);
vi.mock('wailsjs/runtime/runtime', () => ({ EventsOn: (event: string, callback: () => void) => {
    events.set(event, callback); return () => events.delete(event);
} }));
import { useIngressForwardProfiles } from '~/hooks/useIngressForwardProfiles';
function render() {
    harness.stateIndex = 0; harness.refIndex = 0; harness.effects = [];
    return useIngressForwardProfiles();
}
beforeEach(() => {
    vi.clearAllMocks(); harness.states = []; harness.refs = []; events.clear();
    api.ListIngressForwardProfiles.mockResolvedValue([{ id: 'a' }]);
    api.GetIngressForwardCapabilities.mockResolvedValue({ supported: true, reason: '' });
    api.StopIngressForwardProfile.mockResolvedValue(undefined);
    api.StartIngressForwardProfile.mockResolvedValue(undefined);
});
describe('ingress profile state', () => {
    it('loads all profiles and refreshes on backend events without requiring a Wails window', async () => {
        render(); const cleanup = harness.effects[0]();
        await render().refresh();
        expect(api.ListIngressForwardProfiles).toHaveBeenCalledWith();
        expect(render().profiles).toEqual([{ id: 'a' }]);
        api.ListIngressForwardProfiles.mockResolvedValue([{ id: 'b' }]);
        events.get('ingress-forward-profiles-changed')!();
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
        expect(render().profiles).toEqual([{ id: 'b' }]);
        cleanup(); expect(events.size).toBe(0);
    });
    it('rejects duplicate operations while allowing another cluster to stop', async () => {
        let finish!: () => void;
        api.StartIngressForwardProfile.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
        const pending = render().start('a');
        await expect(render().start('a')).rejects.toThrow('already in progress');
        await render().stop('b');
        expect(api.StartIngressForwardProfile).toHaveBeenCalledTimes(1);
        expect(api.StopIngressForwardProfile).toHaveBeenCalledWith('b');
        finish(); await pending;
    });
    it('ignores stale list responses after a newer refresh', async () => {
        let finish!: (profiles: any[]) => void;
        api.ListIngressForwardProfiles.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
        const first = render().refresh();
        api.ListIngressForwardProfiles.mockResolvedValue([{ id: 'current' }]);
        await render().refresh();
        finish([{ id: 'stale' }]); await first;
        expect(render().profiles).toEqual([{ id: 'current' }]);
    });
    it.each(['start-first', 'stop-first'])('cancels a pending start and stays busy until both settle (%s)', async completionOrder => {
        let finishStart!: () => void;
        let finishStop!: () => void;
        api.StartIngressForwardProfile.mockReturnValue(new Promise<void>(resolve => { finishStart = resolve; }));
        api.StopIngressForwardProfile.mockReturnValue(new Promise<void>(resolve => { finishStop = resolve; }));
        const starting = render().start('a');
        const stopping = render().stop('a');
        expect(api.StopIngressForwardProfile).toHaveBeenCalledWith('a');
        expect(render().pendingStarts.has('a')).toBe(true);
        expect(render().pendingStops.has('a')).toBe(true);
        await expect(render().stop('a')).rejects.toThrow('already in progress');
        if (completionOrder === 'start-first') { finishStart(); await starting; }
        else { finishStop(); await stopping; }
        expect(render().pending.has('a')).toBe(true);
        expect(render().pendingStops.has('a')).toBe(true);
        await expect(render().start('a')).rejects.toThrow('already in progress');
        await expect(render().remove('a')).rejects.toThrow('already in progress');
        if (completionOrder === 'start-first') { finishStop(); await stopping; }
        else { finishStart(); await starting; }
        expect(render().pending.has('a')).toBe(false);
        expect(render().pendingStarts.has('a')).toBe(false);
        expect(render().pendingStops.has('a')).toBe(false);
    });
    it('does not turn an acknowledged cancellation into a startup error', async () => {
        let rejectStart!: (reason: Error) => void;
        api.StartIngressForwardProfile.mockReturnValue(new Promise<void>((_, reject) => { rejectStart = reject; }));
        const starting = render().start('a');
        const rejected = expect(starting).rejects.toThrow('cancelled');
        await render().stop('a');
        rejectStart(new Error('startup cancelled'));
        await rejected;
        expect(render().error).toBe('');
        expect(render().pending.size).toBe(0);
    });
    it('allows retrying a failed cancellation without releasing the pending start', async () => {
        let finishStart!: () => void;
        api.StartIngressForwardProfile.mockReturnValue(new Promise<void>(resolve => { finishStart = resolve; }));
        api.StopIngressForwardProfile.mockRejectedValueOnce(new Error('cleanup failed'));
        const starting = render().start('a');
        await expect(render().stop('a')).rejects.toThrow('cleanup failed');
        expect(render().pending.has('a')).toBe(true);
        expect(render().pendingStops.has('a')).toBe(false);
        expect(render().error).toContain('cleanup failed');
        await render().stop('a');
        expect(api.StopIngressForwardProfile).toHaveBeenCalledTimes(2);
        finishStart(); await starting;
        expect(render().pending.size).toBe(0);
    });
});

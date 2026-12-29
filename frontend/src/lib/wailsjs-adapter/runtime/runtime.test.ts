import { afterEach, describe, expect, it, vi } from 'vitest';
import { initializeDesktop, isDesktopOrigin, isInServerMode } from '../desktop';
import {
    ClipboardGetText, ClipboardSetText, Environment, EventsEmit, EventsOffAll,
    EventsOn, EventsOnce, OnFileDrop, WindowToggleMaximise,
} from './runtime';

afterEach(() => {
    EventsOffAll();
    vi.unstubAllGlobals();
});

function nativeWindow() {
    const listeners = new Map<string, Set<(event: { data: unknown }) => void>>();
    const runtime = {
        Events: {
            OnMultiple: vi.fn((name: string, listener: (event: { data: unknown }) => void, _limit: number) => {
                const callbacks = listeners.get(name) ?? new Set();
                listeners.set(name, callbacks);
                callbacks.add(listener);
                return () => callbacks.delete(listener);
            }),
            OffAll: () => listeners.clear(),
            Emit: vi.fn(),
        },
        System: { Environment: async () => ({ OS: 'darwin', Arch: 'arm64', Debug: true }) },
        Window: { ToggleMaximise: vi.fn() },
    };
    const clipboard = { Text: async () => 'clipboard', SetText: vi.fn() };
    vi.stubGlobal('window', { kubikles: { clipboard, runtime } });
    const deliver = (name: string, data: unknown) => listeners.get(name)?.forEach(cb => cb({ data }));
    return { runtime, clipboard, deliver };
}

describe('Wails desktop bridge', () => {
    it('selects the native origins before the runtime loads', () => {
        expect(isDesktopOrigin(new URL('wails://wails/'))).toBe(true);
        expect(isDesktopOrigin(new URL('wails://localhost:9245/'))).toBe(true);
        expect(isDesktopOrigin(new URL('http://wails.localhost/'))).toBe(true);
        expect(isDesktopOrigin(new URL('http://localhost:8080/'))).toBe(false);
        expect(isDesktopOrigin(new URL('https://wails.localhost.example/'))).toBe(false);
    });

    it('leaves a browser session on the WebSocket transport', async () => {
        vi.stubGlobal('window', { location: new URL('http://127.0.0.1:8080/') });
        await initializeDesktop();
        expect(window.kubikles).toBeUndefined();
        expect(isInServerMode()).toBe(true);
        const socket = { readyState: 0, onmessage: vi.fn() };
        vi.stubGlobal('WebSocket', class {
            static CONNECTING = 0;
            static OPEN = 1;
            constructor() { return socket; }
        });
        const callback = vi.fn();
        EventsOnce('rows', callback);
        const message = { data: JSON.stringify({ type: 'event', name: 'rows', data: [1, 2] }) };
        socket.onmessage(message);
        socket.onmessage(message);
        expect(callback.mock.calls).toEqual([[[1, 2]]]);
    });

    it('preserves a single array, positional arguments and events with no payload', () => {
        const { deliver, runtime } = nativeWindow();
        const callback = vi.fn();
        EventsOn('change', callback);
        deliver('change', [['first', 'second']]);
        deliver('change', ['pod', 7]);
        deliver('change', null);
        expect(callback.mock.calls).toEqual([[['first', 'second']], ['pod', 7], []]);
        EventsEmit('change', ['first', 'second']);
        expect(runtime.Events.Emit).toHaveBeenCalledWith('change', [['first', 'second']]);
        EventsOnce('next', callback);
        expect(runtime.Events.OnMultiple).toHaveBeenLastCalledWith('next', expect.any(Function), 1);
    });

    it('unsubscribes just the file browser that closed', () => {
        const { deliver } = nativeWindow();
        const closed = vi.fn(), open = vi.fn();
        const unsubscribe = OnFileDrop(closed);
        OnFileDrop(open);
        unsubscribe();
        deliver('kubikles:files-dropped', [11, 22, ['a', 'b']]);
        expect(closed).not.toHaveBeenCalled();
        expect(open).toHaveBeenCalledWith(11, 22, ['a', 'b']);
    });

    it('maps the v3 system, clipboard and window APIs', async () => {
        const { runtime, clipboard } = nativeWindow();
        expect(await Environment()).toEqual({ platform: 'darwin', arch: 'arm64', buildType: 'debug' });
        expect(await ClipboardGetText()).toBe('clipboard');
        expect(await ClipboardSetText('hello')).toBe(true);
        expect(clipboard.SetText).toHaveBeenCalledWith('hello');
        clipboard.SetText.mockRejectedValueOnce(new Error('unavailable'));
        await expect(ClipboardSetText('hello')).rejects.toThrow('unavailable');
        WindowToggleMaximise();
        expect(runtime.Window.ToggleMaximise).toHaveBeenCalledOnce();
    });
});

import { desktopBridge, isInServerMode } from '../desktop';

export { isInServerMode };
type Listener = (...args: any[]) => void;

// =============================================================================
// WEBSOCKET CONNECTION (Server Mode Only)
// =============================================================================

let ws: WebSocket | null = null;
let wsConnecting = false;
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let hasConnectedBefore = false; // true after the first successful open
let currentClientId: string | null = null; // Server-assigned client ID for session tracking
const eventListeners = new Map<string, Set<Listener>>();

// Get the current WebSocket client ID (server mode only, used for session ownership)
export function getClientId() {
    return currentClientId;
}

function connectWebSocket() {
    if (!isInServerMode()) return;
    if (ws?.readyState === WebSocket.OPEN || ws?.readyState === WebSocket.CONNECTING || wsConnecting) return;

    wsConnecting = true;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    try {
        ws = new WebSocket(wsUrl);

        ws.onopen = () => {
            console.log('[WS] Connected');
            wsConnecting = false;
            // Events sent while disconnected (including when the server cut off
            // a slow client) are lost, so tell listeners to re-list.
            if (hasConnectedBefore) {
                eventListeners.get('ws:reconnected')?.forEach(cb => {
                    try { cb(undefined); } catch (err) { console.error('[WS] reconnect handler error:', err); }
                });
            }
            hasConnectedBefore = true;
            if (wsReconnectTimer) {
                clearTimeout(wsReconnectTimer);
                wsReconnectTimer = null;
            }
        };

        ws.onmessage = (event) => {
            try {
                const msg = JSON.parse(event.data);
                const eventName = msg.name;
                if (eventName && (msg.type === 'event' || !msg.type)) {
                    // Capture client ID from connected event for session ownership
                    if (eventName === 'connected' && msg.data?.clientId) {
                        currentClientId = msg.data.clientId;
                        console.log('[WS] Client ID:', currentClientId);
                    }
                    const listeners = eventListeners.get(eventName);
                    if (listeners) {
                        listeners.forEach(callback => {
                            try {
                                callback(msg.data);
                            } catch (err) {
                                console.error(`[WS] Event handler error for ${eventName}:`, err);
                            }
                        });
                    }
                }
            } catch (err) {
                console.error('[WS] Message parse error:', err);
            }
        };

        ws.onclose = () => {
            console.log('[WS] Disconnected, reconnecting in 2s...');
            ws = null;
            wsConnecting = false;
            wsReconnectTimer = setTimeout(connectWebSocket, 2000);
        };

        ws.onerror = (err) => {
            console.error('[WS] Error:', err);
            wsConnecting = false;
        };
    } catch (err) {
        console.error('[WS] Connection error:', err);
        wsConnecting = false;
        wsReconnectTimer = setTimeout(connectWebSocket, 2000);
    }
}

// Initialize WebSocket on module load in server mode
if (typeof window !== 'undefined' && isInServerMode()) {
    connectWebSocket();
}

// =============================================================================
// EVENT FUNCTIONS (Actively Used)
// =============================================================================

export function EventsOnMultiple(eventName: string, callback: Listener, maxCallbacks: number) {
    const runtime = desktopBridge()?.runtime;
    if (!runtime) {
        if (!eventListeners.has(eventName)) {
            eventListeners.set(eventName, new Set());
        }
        const actualCallback = (maxCallbacks > 0)
            ? (() => {
                let remaining = maxCallbacks;
                return (data: unknown) => {
                    if (remaining <= 0) return;
                    remaining--;
                    callback(data);
                    if (remaining <= 0) {
                        eventListeners.get(eventName)?.delete(actualCallback);
                    }
                };
            })()
            : callback;
        eventListeners.get(eventName)!.add(actualCallback);
        connectWebSocket();
        // Return cleanup that only removes this specific callback
        return () => { eventListeners.get(eventName)?.delete(actualCallback); };
    }
    // The desktop host always sends the complete argument list as data.
    // A single list argument must reach the listener as one value.
    return runtime.Events.OnMultiple(eventName, event => callback(...(event.data ?? [])), maxCallbacks);
}

export function EventsOn(eventName: string, callback: Listener) {
    return EventsOnMultiple(eventName, callback, -1);
}

export function EventsOff(eventName: string, ...additionalEventNames: string[]) {
    if (isInServerMode()) {
        [eventName, ...additionalEventNames].forEach(name => eventListeners.delete(name));
        return;
    }
    desktopBridge()?.runtime.Events.Off(eventName, ...additionalEventNames);
}

export function EventsOffAll() {
    if (isInServerMode()) {
        eventListeners.clear();
        return;
    }
    desktopBridge()?.runtime.Events.OffAll();
}

// Test-only: dispatch an event locally to all registered listeners (server mode only).
// Mirrors the ws.onmessage dispatch path for unit testing event subscription lifecycle.
export function _testDispatchEvent(eventName: string, data: unknown) {
    const listeners = eventListeners.get(eventName);
    if (listeners) {
        listeners.forEach(cb => { try { cb(data); } catch (_) {} });
    }
}

export function EventsOnce(eventName: string, callback: Listener) {
    return EventsOnMultiple(eventName, callback, 1);
}

export function EventsEmit(eventName: string, ...args: unknown[]) {
    if (isInServerMode()) {
        fetch('/api/emit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: eventName, data: args[0] }),
        }).catch(err => console.error('[EventsEmit] Error:', err));
        return;
    }
    return desktopBridge()?.runtime.Events.Emit(eventName, args);
}

export function BrowserOpenURL(url: string) {
    const runtime = desktopBridge()?.runtime;
    if (runtime) return runtime.Browser.OpenURL(url);
    window.open(url, '_blank', 'noopener,noreferrer');
}

export async function Environment() {
    const runtime = desktopBridge()?.runtime;
    if (!runtime) return { buildType: 'server', platform: navigator.platform, arch: 'unknown' };
    const env = await runtime.System.Environment();
    return { buildType: env.Debug ? 'debug' : 'production', platform: env.OS, arch: env.Arch };
}

export function WindowToggleMaximise() {
    return desktopBridge()?.runtime?.Window.ToggleMaximise();
}

export function ClipboardGetText() {
    const runtime = desktopBridge()?.runtime;
    return runtime ? runtime.Clipboard.Text() : navigator.clipboard.readText();
}

export async function ClipboardSetText(text: string): Promise<boolean> {
    const runtime = desktopBridge()?.runtime;
    if (runtime) await runtime.Clipboard.SetText(text);
    else await navigator.clipboard.writeText(text);
    return true;
}

// v3 delivers local paths only for elements marked data-file-drop-target.
// The active file browser also checks that the drop landed inside its panel.
export function OnFileDrop(callback: (x: number, y: number, paths: string[]) => void) {
    if (isInServerMode()) return () => {};
    return EventsOn('kubikles:files-dropped', callback);
}

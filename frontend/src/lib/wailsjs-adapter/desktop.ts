// The same UI also runs through the HTTP server. Loading the Wails runtime
// installs DOM listeners and starts IPC, so only import it in a native window.
export type NativeService = typeof import('../../../bindings/kubikles/internal/app/app');

interface DesktopBridge {
    app: NativeService;
    clipboard: typeof import('../../../bindings/kubikles/internal/app/desktopclipboard');
    runtime: typeof import('@wailsio/runtime');
}

declare global {
    interface Window {
        kubikles?: DesktopBridge;
    }
}

export function desktopBridge(): DesktopBridge | undefined {
    return typeof window === 'undefined' ? undefined : window.kubikles;
}

export function isInServerMode(): boolean {
    return !desktopBridge()?.runtime;
}

// Wails injects its environment after navigation on macOS. Packaged builds
// keep the existing WebKit origin. The development proxy uses localhost.
export function isDesktopOrigin({ protocol, hostname }: Pick<Location, 'protocol' | 'hostname'>): boolean {
    return (protocol === 'wails:' && (hostname === 'wails' || hostname === 'localhost')) ||
        (protocol === 'http:' && hostname === 'wails.localhost');
}

export async function initializeDesktop() {
    if (!isDesktopOrigin(window.location)) return;
    const [app, clipboard, runtime] = await Promise.all([
        import('../../../bindings/kubikles/internal/app/app'),
        import('../../../bindings/kubikles/internal/app/desktopclipboard'),
        import('@wailsio/runtime'),
    ]);
    window.kubikles = { app, clipboard, runtime };
}

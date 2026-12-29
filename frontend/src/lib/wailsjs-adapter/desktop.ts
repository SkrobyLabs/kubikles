// The same UI also runs through the HTTP server. Loading the Wails runtime
// installs DOM listeners and starts IPC, so only import it in a native window.
interface DesktopBridge {
    app: typeof import('../../../bindings/kubikles/internal/app/app');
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

// Wails injects its environment after navigation on macOS. The native origin
// is already known when the first module runs, including with the Vite proxy.
export function isDesktopOrigin({ protocol, hostname }: Pick<Location, 'protocol' | 'hostname'>): boolean {
    return (protocol === 'wails:' && hostname === 'localhost') ||
        (protocol === 'http:' && hostname === 'wails.localhost');
}

export async function initializeDesktop() {
    if (!isDesktopOrigin(window.location)) return;
    const [app, runtime] = await Promise.all([
        import('../../../bindings/kubikles/internal/app/app'),
        import('@wailsio/runtime'),
    ]);
    window.kubikles = { app, runtime };
}

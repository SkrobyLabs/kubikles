// Pure helpers for context tabs (see context/ContextTabsContext.tsx).

export interface ContextTab {
    id: string;
    context: string;
    /** The tab's main view. The active tab follows UIContext.activeView. */
    view: string;
    /** Keep a detached tab's position while it lives in another native window. */
    detached?: boolean;
}

/**
 * Mid-tone colours that stay readable on the light and the dark theme.
 * Order is fixed: a context keeps its colour across restarts.
 */
export const CONTEXT_COLORS: readonly string[] = [
    '#3b82f6', // blue
    '#10b981', // emerald
    '#f59e0b', // amber
    '#ec4899', // pink
    '#8b5cf6', // violet
    '#06b6d4', // cyan
    '#f97316', // orange
    '#84cc16', // lime
];

/** The colour of a context, derived from its name (FNV-1a hash). */
export function contextColor(context: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < context.length; i++) {
        hash ^= context.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return CONTEXT_COLORS[(hash >>> 0) % CONTEXT_COLORS.length];
}

/** The tab to activate after closing `closingId`: its left neighbour, else its right neighbour. */
export function neighbourAfterClose(tabs: readonly ContextTab[], closingId: string): ContextTab | null {
    const index = tabs.findIndex(tab => tab.id === closingId);
    if (index < 0) return null;
    return tabs[index - 1] ?? tabs[index + 1] ?? null;
}

export function savedNamespaces(context: string): string[] {
    try {
        const saved = JSON.parse(localStorage.getItem(`kubikles_state_${context}`) || '{}');
        if (typeof saved?.namespace === 'string' && saved.namespace) return [saved.namespace];
        if (Array.isArray(saved?.namespaces) && saved.namespaces.length &&
            saved.namespaces.every((item: unknown) => typeof item === 'string' && item)) return saved.namespaces;
    } catch { /* A damaged or blocked preference should not prevent connection. */ }
    return ['*'];
}

// A kubeconfig server or proxy URL can contain user info or query credentials.
export function displayEndpoint(value: string) {
    if (!value) return 'No server';
    try {
        const url = new URL(value);
        return url.protocol + '//' + url.host + (url.pathname !== '/' ? url.pathname : '');
    } catch { return 'Invalid address'; }
}

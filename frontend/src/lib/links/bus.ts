/**
 * Requests to the Kubikles link controller (components/links/LinkController.tsx) from places
 * outside it: the open button, the tab menu, the command palette and the app menu. The controller
 * also reports here whether it is opening a link, so the open button can show it.
 */

import type { LinkSpec } from './codec';

export interface LinkHandlers {
    openLocal(link: LinkSpec): void;
    /** Reads the clipboard and opens the link in it. Call it from the input event, before any await. */
    openFromClipboard(): void;
    /** Copies the link of the current view (no pointer target: menus and the palette). */
    copyCurrent(): void;
    copyTab(tabId: string, anchor?: Element | null): void;
}

let handlers: LinkHandlers | null = null;

export function setLinkHandlers(next: LinkHandlers): () => void {
    handlers = next;
    return () => {
        if (handlers === next) handlers = null;
    };
}

// Only for destinations from this running application. Clipboard and external links use the shared resolver.
export function requestOpenLocal(link: LinkSpec): void {
    handlers?.openLocal(link);
}

export function requestOpenFromClipboard(): void {
    handlers?.openFromClipboard();
}

export function requestCopyCurrent(): void {
    handlers?.copyCurrent();
}

export function requestTabCopy(tabId: string, anchor?: Element | null): void {
    handlers?.copyTab(tabId, anchor);
}

let following = false;
const followingListeners = new Set<() => void>();

export function setFollowing(value: boolean): void {
    if (following === value) return;
    following = value;
    for (const fn of [...followingListeners]) fn();
}

/** True while the controller opens a link. */
export function isFollowing(): boolean {
    return following;
}

export function subscribeFollowing(fn: () => void): () => void {
    followingListeners.add(fn);
    return () => {
        followingListeners.delete(fn);
    };
}

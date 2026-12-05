/**
 * Requests to the Kubikles link controller (components/links/LinkController.tsx) from places
 * outside it: the receive button follows a link, a tab menu copies the link of its tab.
 */

import type { LinkSpec } from './codec';

type Handlers = {
    follow?: (link: LinkSpec) => void;
    copyTab?: (tabId: string, anchor?: Element | null) => void;
};

let handlers: Handlers = {};

export function setLinkHandlers(next: Handlers): () => void {
    handlers = next;
    return () => {
        if (handlers === next) handlers = {};
    };
}

export function followLink(link: LinkSpec): void {
    handlers.follow?.(link);
}

export function copyTabLink(tabId: string, anchor?: Element | null): void {
    handlers.copyTab?.(tabId, anchor);
}

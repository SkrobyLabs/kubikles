/**
 * Requests to the Kubikles link controller (components/squirt/SquirtController.tsx) from places
 * outside it: the receive button follows a link, a tab menu copies the link of its tab.
 */

import type { Squirt } from './codec';

type Handlers = {
    follow?: (squirt: Squirt) => void;
    copyTab?: (tabId: string, anchor?: Element | null) => void;
};

let handlers: Handlers = {};

export function setSquirtHandlers(next: Handlers): () => void {
    handlers = next;
    return () => {
        if (handlers === next) handlers = {};
    };
}

export function followSquirt(squirt: Squirt): void {
    handlers.follow?.(squirt);
}

export function copyTabLink(tabId: string, anchor?: Element | null): void {
    handlers.copyTab?.(tabId, anchor);
}

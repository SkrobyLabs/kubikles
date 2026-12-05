/**
 * Tab openers and tab state for Kubikles links.
 *
 * Openers: the action hooks of the lists register the functions a click calls (show details,
 * edit YAML, logs, shell), keyed by Kind and action. A received link opens its tab through the
 * same function, so the tab is the one a click would open (same id, same props).
 *
 * Tab state: tab contents report state a link needs (the selected container) under their tab id,
 * and read state a link brings (the container to select) when they mount.
 */

import { createContext, useContext, useEffect, useRef } from 'react';
import type { SquirtAction } from './codec';

export type Opener = (object: any) => void;

const openers = new Map<string, Set<Opener>>();
const waiters = new Set<() => void>();

function key(kind: string, action: SquirtAction): string {
    return `${kind}|${action}`;
}

export function registerOpener(kind: string, action: SquirtAction, fn: Opener): () => void {
    const k = key(kind, action);
    let set = openers.get(k);
    if (!set) {
        set = new Set();
        openers.set(k, set);
    }
    set.add(fn);
    for (const wake of [...waiters]) wake();
    return () => {
        set!.delete(fn);
        if (set!.size === 0) openers.delete(k);
    };
}

export function getOpener(kind: string, action: SquirtAction): Opener | undefined {
    const set = openers.get(key(kind, action));
    if (!set || set.size === 0) return undefined;
    let last: Opener | undefined;
    for (const fn of set) last = fn;
    return last;
}

/** The opener once a list that has it mounts, or undefined after the timeout. */
export function waitForOpener(kind: string, action: SquirtAction, timeoutMs: number): Promise<Opener | undefined> {
    const now = getOpener(kind, action);
    if (now) return Promise.resolve(now);
    return new Promise(resolve => {
        const wake = () => {
            const fn = getOpener(kind, action);
            if (!fn) return;
            cleanup();
            resolve(fn);
        };
        const timer = setTimeout(() => {
            cleanup();
            resolve(undefined);
        }, timeoutMs);
        const cleanup = () => {
            clearTimeout(timer);
            waiters.delete(wake);
        };
        waiters.add(wake);
    });
}

/**
 * Registers an opener while the calling component is mounted. The latest fn is always called,
 * so callers can pass a new function each render.
 */
export function useShareOpener(kind: string, action: SquirtAction, fn: Opener | null | undefined): void {
    const ref = useRef(fn);
    ref.current = fn;
    const enabled = !!fn;
    useEffect(() => {
        if (!enabled) return;
        return registerOpener(kind, action, obj => ref.current?.(obj));
    }, [kind, action, enabled]);
}

// ---------------------------------------------------------------------------------------------
// Tab state
// ---------------------------------------------------------------------------------------------

export interface TabShareState {
    container?: string;
    /** Pod a log viewer shows when the user switched to a sibling pod. */
    pod?: string;
}

const tabState = new Map<string, TabShareState>();

/** The id of the bottom tab a component renders in (null outside the bottom panel). */
export const TabIdContext = createContext<string | null>(null);

export function getTabShareState(tabId: string): TabShareState | undefined {
    return tabState.get(tabId);
}

/** Reports the share state of the tab this component renders in. */
export function useTabShareState(state: TabShareState): void {
    const tabId = useContext(TabIdContext);
    const { container, pod } = state;
    useEffect(() => {
        if (!tabId) return;
        const entry = { container, pod };
        tabState.set(tabId, entry);
        return () => {
            if (tabState.get(tabId) === entry) tabState.delete(tabId);
        };
    }, [tabId, container, pod]);
}

const PENDING_TTL_MS = 30_000;
const pendingContainers = new Map<string, { container: string; until: number }>();

function pendingKey(action: SquirtAction, namespace: string | undefined, name: string): string {
    return `${action}|${namespace ?? ''}/${name}`;
}

/** A received link asks for this container in the shell or logs tab it opens next. */
export function setPendingContainer(action: SquirtAction, namespace: string | undefined, name: string, container: string): void {
    pendingContainers.set(pendingKey(action, namespace, name), { container, until: Date.now() + PENDING_TTL_MS });
}

/** The container a received link asks for, once. */
export function takePendingContainer(action: SquirtAction, namespace: string | undefined, name: string): string | undefined {
    const k = pendingKey(action, namespace, name);
    const entry = pendingContainers.get(k);
    pendingContainers.delete(k);
    return entry && entry.until > Date.now() ? entry.container : undefined;
}

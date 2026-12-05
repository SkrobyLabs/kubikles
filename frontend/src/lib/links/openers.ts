/**
 * Openers and tab state for Kubikles links.
 *
 * Openers: list action hooks register the functions a click calls (show details, edit, logs,
 * shell), keyed by view and action. A received link opens its tab through the same function, so
 * the tab is the one a click opens (same id, same props). The view id names the API group too
 * (custom resources have their own view ids), so two kinds with one name do not collide.
 *
 * Tab state: tab contents report what a link needs (the selected container) under their tab id.
 * A link brings an intent (a container, a confirmation step) to the tab it opens: a new tab reads
 * it when it mounts, an open tab of the same object gets it at once (useLinkIntent).
 */

import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LinkAction } from './codec';
import { TabIdContext } from '~/context/TabIdContext';
import { MainListContext } from '~/context/MainListContext';

export type Opener = (object: any) => void;


// The handlers per key, latest last. A details panel can register the same key as its list.
const openers = new Map<string, Opener[]>();

function key(view: string, action: LinkAction): string {
    return `${view}|${action}`;
}

export function registerOpener(view: string, action: LinkAction, fn: Opener): () => void {
    const k = key(view, action);
    const stack = openers.get(k) ?? [];
    stack.push(fn);
    openers.set(k, stack);
    return () => {
        const now = openers.get(k);
        if (!now) return;
        const i = now.lastIndexOf(fn);
        if (i >= 0) now.splice(i, 1);
        if (now.length === 0) openers.delete(k);
    };
}

export function getOpener(view: string, action: LinkAction): Opener | undefined {
    const stack = openers.get(key(view, action));
    return stack && stack.length > 0 ? stack[stack.length - 1] : undefined;
}

/**
 * Registers an opener while the calling component is mounted. The latest fn is always called, so
 * callers can pass a new function each render. Only a component of the main view registers, and
 * only for that view: action hooks also run in details panels and other views, and those must
 * not take the link. No view (an unknown kind) registers nothing.
 */
export function useLinkOpener(view: string | undefined, action: LinkAction, fn: Opener | null | undefined): void {
    const ref = useRef(fn);
    useLayoutEffect(() => {
        ref.current = fn;
    });
    const mainView = useContext(MainListContext)?.view;
    const enabled = !!fn && !!view && view === mainView;
    useEffect(() => {
        if (!enabled || !view) return;
        return registerOpener(view, action, obj => ref.current?.(obj));
    }, [view, action, enabled]);
}

// ---------------------------------------------------------------------------------------------
// The main list
// ---------------------------------------------------------------------------------------------

export interface MountedList {
    view: string;
    context: string;
}

const mountedLists: MountedList[] = [];

/** The main list marks its view as mounted, so a link waits for the new view, not the old one. */
export function markListMounted(list: MountedList): () => void {
    mountedLists.push(list);
    return () => {
        const i = mountedLists.lastIndexOf(list);
        if (i >= 0) mountedLists.splice(i, 1);
    };
}

export function mountedList(): MountedList | null {
    return mountedLists.length > 0 ? mountedLists[mountedLists.length - 1] : null;
}

// ---------------------------------------------------------------------------------------------
// Tab state and link intents
// ---------------------------------------------------------------------------------------------

export interface TabLinkState {
    container?: string;
    /** Pod a log viewer shows when the user switched to a sibling pod. */
    pod?: string;
}

/** What a received link asks of the tab it opens. */
export interface LinkIntent {
    container?: string;
    /** Wait for a click before the tab runs a command in the pod (shell, file browser). */
    confirm?: boolean;
    /** The context the link resolved to, shown in the confirmation. */
    context?: string;
}

const tabs = new Map<string, TabLinkState>();

export function getTabLinkState(tabId: string): TabLinkState | undefined {
    return tabs.get(tabId);
}

/** Reports the link state of the bottom tab this component renders in. */
export function useTabLink(state: TabLinkState): void {
    const tabId = useContext(TabIdContext);
    const { container, pod } = state;
    useEffect(() => {
        if (!tabId) return;
        const entry: TabLinkState = { container, pod };
        tabs.set(tabId, entry);
        return () => {
            if (tabs.get(tabId) === entry) tabs.delete(tabId);
        };
    }, [tabId, container, pod]);
}

/** Intents for tabs that a link is about to open, keyed by context, action and object. */
const PENDING_TTL_MS = 10_000;
const pending = new Map<string, { intent: LinkIntent; until: number }>();

export function intentKey(context: string, action: LinkAction, namespace: string | undefined, name: string): string {
    return `${context}|${action}|${namespace ?? ''}/${name}`;
}

// Open tabs that take intents: a listener returns true when the intent is for its tab.
type IntentListener = (k: string, intent: LinkIntent) => boolean;
const intentListeners = new Set<IntentListener>();

/** Gives the intent to the open tab of the object, or keeps it for the tab that mounts next. */
export function setPendingIntent(k: string, intent: LinkIntent, now = Date.now()): void {
    for (const fn of [...intentListeners]) {
        if (fn(k, intent)) return;
    }
    pending.set(k, { intent, until: now + PENDING_TTL_MS });
}

/**
 * The intent for a tab that mounts now. It reads without removing, so a render that runs twice
 * (React StrictMode) sees the same intent; clearPendingIntent removes it after the mount.
 */
export function peekPendingIntent(k: string, now = Date.now()): LinkIntent | undefined {
    const entry = pending.get(k);
    if (!entry) return undefined;
    if (entry.until <= now) {
        pending.delete(k);
        return undefined;
    }
    return entry.intent;
}

export function clearPendingIntent(k: string): void {
    pending.delete(k);
}

/**
 * Takes the intent for key k at once. An opener that runs a command in a pod (shell, file
 * browser) calls this when it opens its tab and passes the intent as a prop: the tab can mount
 * later than the intent lives (a closed bottom panel), and it must still wait for a click.
 */
export function takePendingIntent(k: string, now = Date.now()): LinkIntent | undefined {
    const intent = peekPendingIntent(k, now);
    pending.delete(k);
    return intent;
}

/** Takes the intents for key k while subscribed; the hook below uses it. */
export function subscribeLinkIntent(k: string, fn: (intent: LinkIntent) => void): () => void {
    const listener: IntentListener = (key, intent) => {
        if (key !== k) return false;
        fn(intent);
        return true;
    };
    intentListeners.add(listener);
    return () => {
        intentListeners.delete(listener);
    };
}

/**
 * The intents of received links for a tab, keyed by intentKey (null: the tab takes none). It
 * returns the intent of the link that opened the tab; later intents (a link to the object while
 * its tab is open) go to onIntent.
 */
export function useLinkIntent(k: string | null, onIntent: (intent: LinkIntent) => void): LinkIntent | undefined {
    const [initial] = useState(() => (k ? peekPendingIntent(k) : undefined));
    const ref = useRef(onIntent);
    useLayoutEffect(() => {
        ref.current = onIntent;
    });
    useEffect(() => {
        if (k && initial) clearPendingIntent(k);
        // Only the intent of the first render is cleared.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    useEffect(() => (k ? subscribeLinkIntent(k, intent => ref.current(intent)) : undefined), [k]);
    return initial;
}

if (import.meta.hot) {
    import.meta.hot.dispose(() => {
        openers.clear();
        mountedLists.length = 0;
        tabs.clear();
        pending.clear();
        intentListeners.clear();
    });
}

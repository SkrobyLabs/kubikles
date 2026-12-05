/**
 * A request to show a row of a list, made by a received Kubikles link. The main list of the
 * requested view and context takes it when it mounts. It is a small store outside React state,
 * so a request does not re-render every component that reads the UI context.
 */

export type FocusOutcome =
    /** recreated: the row has the linked name but another uid (deleted and created again). */
    | { found: true; recreated?: boolean; clearedSearch?: string }
    | {
        found: false;
        /** missing: not in the list. hidden: a filter or a layout hides it. error: the list failed. cancelled: replaced or expired. */
        reason: 'missing' | 'hidden' | 'error' | 'cancelled';
        detail?: string;
        /** The search text the list cleared because it hid the row (mayClearSearch). */
        clearedSearch?: string;
    };

export interface ListFocusRequest {
    view: string;
    /** The context the request is for. A list of another context ignores it. */
    context: string;
    sort?: { key: string; direction: 'asc' | 'desc' };
    target?: { uid?: string; name: string; namespace?: string };
    /**
     * Move the keyboard focus to the row. Only a row link asks: for a tab link the focus belongs
     * to the tab (or to its Connect button).
     */
    takeFocus?: boolean;
    /**
     * Clear the user's search when it hides the row. Only a row link asks: a tab link does not
     * change the list the user filtered.
     */
    mayClearSearch?: boolean;
    createdAt: number;
    /** Called once with the outcome. */
    onResult?: (outcome: FocusOutcome) => void;
}

/** A request that no list takes in this time is dropped. */
export const LIST_FOCUS_TTL_MS = 30_000;

let pending: ListFocusRequest | null = null;
const listeners = new Set<() => void>();

function settle(request: ListFocusRequest | null, outcome: FocusOutcome): void {
    request?.onResult?.(outcome);
}

/** Replaces any pending request (which then reports 'cancelled') and wakes the lists. */
export function requestListFocus(request: Omit<ListFocusRequest, 'createdAt'>, now = Date.now()): void {
    const old = pending;
    pending = { ...request, createdAt: now };
    settle(old, { found: false, reason: 'cancelled' });
    for (const fn of [...listeners]) fn();
}

/** Drops the pending request, which reports 'cancelled'. */
export function cancelListFocus(): void {
    const old = pending;
    pending = null;
    settle(old, { found: false, reason: 'cancelled' });
}

/** True when a live request waits for this view and context. */
export function hasListFocus(view: string, context: string, now = Date.now()): boolean {
    return !!pending && pending.view === view && pending.context === context && now - pending.createdAt <= LIST_FOCUS_TTL_MS;
}

/** Takes the request for this view and context, or null. An expired request is dropped. */
export function takeListFocus(view: string, context: string, now = Date.now()): ListFocusRequest | null {
    if (!pending) return null;
    if (now - pending.createdAt > LIST_FOCUS_TTL_MS) {
        cancelListFocus();
        return null;
    }
    if (pending.view !== view || pending.context !== context) return null;
    const request = pending;
    pending = null;
    return request;
}

export function subscribeListFocus(fn: () => void): () => void {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
}

if (import.meta.hot) import.meta.hot.dispose(() => cancelListFocus());

export interface RowRef {
    uid?: string;
    name?: string;
    namespace?: string;
}

/**
 * The row a request targets: the row with its uid, else the row with its name and namespace. A
 * name match whose uid differs is the object created again under the same name (recreated).
 */
export function findRow<T>(rows: readonly T[], target: NonNullable<ListFocusRequest['target']>, ref: (row: T) => RowRef): { index: number; recreated: boolean } | null {
    let byName = -1;
    for (let i = 0; i < rows.length; i++) {
        const r = ref(rows[i]);
        if (target.uid && r.uid === target.uid) return { index: i, recreated: false };
        if (byName < 0 && r.name === target.name && (r.namespace || '') === (target.namespace || '')) byName = i;
    }
    if (byName < 0) return null;
    return { index: byName, recreated: !!target.uid && ref(rows[byName]).uid !== target.uid };
}

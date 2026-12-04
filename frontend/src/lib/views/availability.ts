import { useEffect, useSyncExternalStore } from 'react';
import { useConfig } from '~/context/ConfigContext';
import { hasRowSchema, isDynamicType } from './schema';
import { getNoticeFeed, loadViewsInfo } from './transport';
import type { ViewsInfo } from './protocol';

// Whether a resource type is served by a Go view in this session. Three inputs decide it: the
// viewStore setting, what the backend reports (enabled, registered types), and a list of kinds
// whose view repeatedly failed (those fall back to the legacy hook). That list is not for the
// whole session: a kind comes back after a cool-down (doubling per repeated failure), at once
// when the event connection comes back, and views that fail while the page is away or offline
// are never put on it.

let infoPromise: Promise<ViewsInfo> | null = null;
let info: ViewsInfo | null = null;
let infoVersion = 0;
const listeners = new Set<() => void>();
const degraded = new Set<string>();

export const KIND_COOLDOWN_MS = 2 * 60_000;
export const KIND_COOLDOWN_MAX_MS = 30 * 60_000;

/** A kind that opened and stayed open this long without failing has earned its failure history back. */
export const KIND_HEALTHY_RESET_MS = 5 * 60_000;

export interface DegradedKind {
    kind: string;
    reason: string;
    at: number;
    /** When the kind is tried again by itself; null for a failure that will not fix itself. */
    retryAt: number | null;
    strikes: number;
    /** A connection-type failure (timeout, network): retried by itself and on reconnect. */
    transient: boolean;
}

/**
 * Whether a failure says the connection was the problem (worth retrying when it is back) as
 * opposed to the backend refusing or not supporting the list (retrying changes nothing).
 */
export function isConnectionFailure(reason: string): boolean {
    return /timed out|timeout|network|failed to fetch|fetch failed|connection|econn|socket|offline|abort|unavailable|\b50[234]\b|load failed/i.test(reason);
}

const degradedInfo = new Map<string, DegradedKind>();
const kindTimers = new Map<string, ReturnType<typeof setTimeout>>();
const healthyTimers = new Map<string, ReturnType<typeof setTimeout>>();
const strikeCount = new Map<string, number>();
let offReconnect: (() => void) | null = null;

function notify(): void {
    infoVersion++;
    for (const l of [...listeners]) l();
}

/** Loads the backend's view info once per session. A failure counts as "views unavailable". */
export function ensureViewsInfo(): Promise<ViewsInfo> {
    if (!infoPromise) {
        infoPromise = loadViewsInfo()
            .catch(() => ({ enabled: false, types: [] as string[] }))
            .then(i => { info = i; notify(); return i; });
    }
    return infoPromise;
}

function clearKind(resourceType: string): boolean {
    const t = kindTimers.get(resourceType);
    if (t) clearTimeout(t);
    kindTimers.delete(resourceType);
    degradedInfo.delete(resourceType);
    return degraded.delete(resourceType);
}

export function resetViewsInfo(): void {
    infoPromise = null;
    info = null;
    for (const kind of [...degraded]) clearKind(kind);
    for (const kind of [...healthyTimers.keys()]) cancelHealthy(kind);
    strikeCount.clear();
    offReconnect?.();
    offReconnect = null;
    notify();
}

/**
 * Puts a kind on the legacy list. A connection-type failure comes back by itself after a
 * cool-down that doubles per repeat (capped) and when the event channel reconnects; any other
 * failure stays until the user retries explicitly (clearKindDegradation), because retrying a
 * list the backend refuses or does not support only costs a visible reload.
 */
export function markKindDegraded(resourceType: string, reason = ''): void {
    if (degraded.has(resourceType)) return;
    cancelHealthy(resourceType);
    const strikes = (strikeCount.get(resourceType) ?? 0) + 1;
    strikeCount.set(resourceType, strikes);
    const transient = isConnectionFailure(reason);
    const wait = Math.min(KIND_COOLDOWN_MAX_MS, KIND_COOLDOWN_MS * 2 ** (strikes - 1));
    const at = Date.now();
    degraded.add(resourceType);
    degradedInfo.set(resourceType, { kind: resourceType, reason, at, retryAt: transient ? at + wait : null, strikes, transient });
    if (transient) {
        kindTimers.set(resourceType, setTimeout(() => {
            kindTimers.delete(resourceType);
            if (clearKind(resourceType)) notify();
        }, wait));
    }
    watchReconnect();
    notify();
}

function cancelHealthy(resourceType: string): void {
    const t = healthyTimers.get(resourceType);
    if (t) clearTimeout(t);
    healthyTimers.delete(resourceType);
}

/**
 * A view of this kind is open and loaded. Its failure history is forgotten only after it stayed
 * that way for a while, so a list that opens fine and then fails keeps its backoff. Returns the
 * function that withdraws the claim (the view closed or failed before the time was up).
 */
export function noteKindHealthy(resourceType: string): () => void {
    if (!healthyTimers.has(resourceType)) {
        healthyTimers.set(resourceType, setTimeout(() => {
            healthyTimers.delete(resourceType);
            strikeCount.delete(resourceType);
        }, KIND_HEALTHY_RESET_MS));
    }
    return () => cancelHealthy(resourceType);
}

/** Lifts every degraded kind and forgets the history (the user asked to retry). */
export function clearKindDegradation(): void {
    let any = false;
    for (const kind of [...degraded]) { clearKind(kind); any = true; }
    strikeCount.clear();
    if (any) notify();
}

/** The event channel is back: only kinds that failed on the connection are worth another try. */
export function clearConnectionDegradation(): void {
    let any = false;
    for (const info of [...degradedInfo.values()]) {
        if (info.transient && clearKind(info.kind)) any = true;
    }
    if (any) notify();
}

export function getDegradedKinds(): DegradedKind[] {
    return [...degradedInfo.values()];
}

/** The reconnect of the event channel is the moment a transient outage is over. */
function watchReconnect(): void {
    if (offReconnect) return;
    try {
        offReconnect = getNoticeFeed().onReconnect(() => clearConnectionDegradation());
    } catch {
        offReconnect = null;
    }
}

export function isKindDegraded(resourceType: string): boolean {
    return degraded.has(resourceType);
}

export { subscribe as subscribeAvailability, getVersion as getAvailabilityVersion };

function subscribe(cb: () => void): () => void {
    listeners.add(cb);
    return () => { listeners.delete(cb); };
}

function getVersion(): number {
    return infoVersion;
}

export type ViewAvailability = 'off' | 'pending' | 'on';

/** Pure decision, kept separate for tests. */
export function decideAvailability(
    resourceType: string, setting: boolean, backend: ViewsInfo | null, degradedKinds: ReadonlySet<string>,
): ViewAvailability {
    if (!setting) return 'off';
    const dynamic = isDynamicType(resourceType);
    if (!dynamic && !hasRowSchema(resourceType)) return 'off';
    if (degradedKinds.has(resourceType)) return 'off';
    if (!backend) return 'pending';
    if (!backend.enabled) return 'off';
    if (dynamic) return backend.dynamic ? 'on' : 'off';
    if (!backend.types.includes(resourceType)) return 'off';
    return 'on';
}

/**
 * 'pending' while the backend has not answered yet: callers keep both paths idle for that
 * moment so a legacy list never starts and then switches over.
 */
export function useViewAvailability(resourceType: string): ViewAvailability {
    const { getConfig } = useConfig();
    const setting = getConfig('performance.viewStore') === true;
    useSyncExternalStore(subscribe, getVersion, getVersion);
    useEffect(() => {
        if (setting && (hasRowSchema(resourceType) || isDynamicType(resourceType))) void ensureViewsInfo();
    }, [setting, resourceType]);
    return decideAvailability(resourceType, setting, info, degraded);
}

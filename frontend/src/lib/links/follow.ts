/**
 * Follows a received Kubikles link: finds the context of its cluster, switches to it, then opens
 * the view, the row or the tab. Plain code with injected ports, so tests drive it with fake
 * clocks and fakes of the backend and the UI.
 *
 * Order of work: everything that can fail without side effects runs first (link checks, cluster
 * search, object fetch), so a failure changes as little as possible. The result says whether
 * the follow changed the context, view or namespaces, so the caller can offer to go back.
 */

import type { LinkAction, LinkSpec } from './codec';
import { detailTabKey, storeTypeForView, viewForKind } from './kinds';
import { resolveContext, type LinkContextInfo, type SearchSummary } from './match';
import type { FocusOutcome, ListFocusRequest } from './listFocus';
import { intentKey, type LinkIntent, type MountedList, type Opener } from './openers';

export const CONNECT_TIMEOUT_MS = 45_000;
export const OPENER_TIMEOUT_MS = 10_000;
export const FOCUS_TIMEOUT_MS = 45_000;
export const POLL_MS = 100;

/**
 * Part of the message of rows.ErrObjectReplaced (pkg/rows/routes.go). Errors cross the Wails
 * bridge as text, so the frontend recognizes the error by this marker.
 */
export const OBJECT_REPLACED_MARKER = 'replaced by a newer object';

export type CancelReason = 'user' | 'deadline' | 'replaced';

export interface FollowPorts {
    linkContexts(): Promise<LinkContextInfo[]>;
    probe(context: string, allowExec: boolean): Promise<string>;
    search(uid: string, skip: string[]): Promise<SearchSummary>;

    /** The context of the UI state. It shows a switch only after the next render, not when switchContext resolves. */
    currentContext(): string;
    /** The context whose namespaces are loaded ('' while loading). */
    readyContext(): string;
    connectionError(): string | null;
    switchContext(name: string): Promise<{ ok: boolean; error?: string }>;

    activeView(): string;
    viewAvailable(view: string): boolean;
    pluginActive(id: string): boolean;
    setActiveView(view: string): void;
    setNamespaces(next: string[] | ((prev: string[]) => string[])): void;
    /** The namespaces of the current context (empty when the account cannot list them). */
    availableNamespaces(): string[];
    /** The namespace selection now. */
    selectedNamespaces(): string[];
    focusList(request: Omit<ListFocusRequest, 'createdAt' | 'onResult'>): Promise<FocusOutcome>;
    mountedList(): MountedList | null;
    getOpener(view: string, action: LinkAction): Opener | undefined;
    fetchObject(ref: { type: string; namespace: string; name: string; uid?: string }): Promise<unknown>;
    setDetailTab(key: string, tab: string): void;
    /** Runs the opener. intent goes to the tab it opens (new or already open). */
    open(opener: Opener, object: unknown, intent: LinkIntent | null, intentKey: string): Promise<void>;

    describe(link: LinkSpec): string;
    viewName(view: string): string;
    actionName(action: LinkAction): string;

    progress(text: string): void;
    log(level: 'info' | 'warn', message: string, data?: Record<string, unknown>): void;
    sleep(ms: number): Promise<void>;
    now(): number;
    serverMode: boolean;
}

export interface FollowResult {
    status: 'opened' | 'failed' | 'cancelled';
    type: 'success' | 'info' | 'warning' | 'error';
    title: string;
    message: string;
    /** True when the follow changed the context, the view or the namespaces. */
    changed: boolean;
    /** A link to the current object, when the linked one was recreated and not opened. */
    openCurrent?: LinkSpec;
}

function objectText(res: { namespace?: string; name: string }): string {
    return res.namespace ? `${res.namespace}/${res.name}` : res.name;
}

/** The message of a thrown value: Error, a Wails error object, or anything else as text. */
export function errorText(err: unknown): string {
    const message = typeof err === 'object' && err !== null ? (err as { message?: unknown }).message : undefined;
    return String(message ?? err ?? 'unknown error');
}

const quoted = (names: string[]) => names.map(n => `"${n}"`).join(', ');

/**
 * replaced: an object with the linked name exists, but it is not the linked one (the backend
 * compares uids). not-found: no object has the name. Other errors are not about the object.
 */
function classify(err: unknown): 'replaced' | 'not-found' | 'forbidden' | 'timeout' | 'other' {
    const text = errorText(err).toLowerCase();
    if (text.includes(OBJECT_REPLACED_MARKER)) return 'replaced';
    if (text.includes('not found')) return 'not-found';
    if (text.includes('forbidden') || text.includes('403')) return 'forbidden';
    if (text.includes('deadline') || text.includes('timeout') || text.includes('timed out')) return 'timeout';
    return 'other';
}

function notFoundMessage(link: LinkSpec, result: Extract<Awaited<ReturnType<typeof resolveContext>>, { ok: false }>): string {
    const parts: string[] = [];
    const named = link.cluster.context ? ` (the sender calls it "${link.cluster.context}")` : '';
    if (result.reason === 'mismatch') {
        parts.push(`Your ${result.mismatched.length > 1 ? 'contexts' : 'context'} ${quoted(result.mismatched)} ${result.mismatched.length > 1 ? 'reach' : 'reaches'} another cluster than the link${named}: the cluster ID differs.`);
    } else if (!link.cluster.uid && result.unchecked.length > 0) {
        // A private or loopback server address, a common cluster name or a context name can fit
        // many clusters: without the ID, such a match alone never opens a link.
        parts.push(`The link has no cluster ID${named}, and what it holds (a private or local server address, a common cluster name, a context name) can fit more than one cluster.`);
    } else if (!link.cluster.uid) {
        parts.push(`The link has no cluster ID, and none of your contexts has the same API server or cluster name${named}.`);
    } else {
        parts.push(`None of your contexts reaches the cluster of this link${named}.`);
    }
    if (result.unchecked.length > 0) {
        parts.push(`${quoted(result.unchecked)} may be it, but Kubikles could not confirm the cluster ID.`);
    }
    const s = result.search;
    if (s?.skippedInteractive) parts.push(`${s.skippedInteractive} ${s.skippedInteractive > 1 ? 'contexts log' : 'context logs'} in through a plugin and ${s.skippedInteractive > 1 ? 'were' : 'was'} not checked.`);
    // The count holds contexts over the search limit and contexts left when the time ran out.
    if (s && (s.notProbed > 0 || s.timedOut)) parts.push(`Kubikles did not check ${s.notProbed || 'some'} more ${s.notProbed === 1 ? 'context' : 'contexts'}: a search checks a limited number of contexts for a limited time.`);
    if (!link.cluster.uid) parts.push('A link has a cluster ID when the account of the sender can read the kube-system namespace.');
    parts.push('Ask the sender which cluster the link is for.');
    return parts.join(' ');
}

function focusMessage(outcome: Exclude<FocusOutcome, { found: true }>, obj: string, viewName: string): string {
    switch (outcome.reason) {
        case 'hidden':
            return `${obj} is in the ${viewName} but ${outcome.detail ?? 'a filter'} hides it.`;
        case 'error':
            return `The ${viewName} could not load its rows${outcome.detail ? `: ${outcome.detail}` : '.'}`;
        case 'cancelled':
            return `The ${viewName} did not take the request.`;
        default:
            return `${obj} is not in the ${viewName}. It may have been deleted.`;
    }
}

/**
 * Follows the link. cancelled is polled after every wait; a non-null value stops the follow.
 */
export async function followLink(link: LinkSpec, p: FollowPorts, cancelled: () => CancelReason | null, source: 'local' | 'shared' = 'shared'): Promise<FollowResult> {
    let changed = false;
    const notes: string[] = [];
    const withNotes = (text: string) => [text, ...notes].join(' ');
    const fail = (type: FollowResult['type'], title: string, message: string, extra: Partial<FollowResult> = {}): FollowResult => {
        p.log('warn', `Kubikles link: ${title}`, { message });
        return { status: 'failed', type, title, message, changed, ...extra };
    };
    const opened = (message: string): FollowResult => {
        p.log('info', 'Kubikles link opened', { target: link.target, view: link.view });
        return { status: 'opened', type: notes.length > 0 ? 'info' : 'success', title: 'Kubikles link opened', message: withNotes(message), changed };
    };
    const stopped = (reason: CancelReason): FollowResult => ({
        status: 'cancelled',
        type: 'info',
        title: 'Kubikles link not opened',
        message: reason === 'deadline' ? 'Opening the link took too long, so Kubikles stopped.' : 'You stopped opening the link.',
        changed,
    });
    // After the switch, the link works in this context only. A context change by the user stops it.
    let home: string | null = null;
    const left = () => home !== null && p.currentContext() !== home;
    const waitUntil = async <T>(check: () => T | null | undefined | false, timeoutMs: number): Promise<T | undefined> => {
        const until = p.now() + timeoutMs;
        for (;;) {
            if (cancelled() || left()) return undefined;
            const value = check();
            if (value) return value;
            if (p.now() >= until) return undefined;
            await p.sleep(POLL_MS);
        }
    };

    // 0. Checks without side effects.
    const res = link.resource;
    let view = link.view;
    let action: LinkAction | undefined;
    let storeType: string | undefined;
    if (link.target === 'tab') {
        action = link.action;
        if (!res?.kind || !action) return fail('warning', 'Link not supported', 'The link does not say which object to open.');
        view = view ?? viewForKind(res.kind);
        if (!view) return fail('warning', 'Link not supported', `Kubikles does not know where ${res.kind} objects are listed.`);
        storeType = storeTypeForView(view);
        if (!storeType) return fail('warning', 'Link not supported', `Kubikles cannot look up ${res.kind} objects.`);
    }

    const unavailable = () => (view && !p.viewAvailable(view)) || (action === 'files' && !p.pluginActive('pod-files'));
    const inactive = () => fail('warning', 'View unavailable', action === 'files'
        ? 'Pod Files is inactive. Check Settings → Plugins.'
        : `The plugin for ${p.viewName(view ?? p.activeView())} is inactive. Check Settings → Plugins.`);
    if (unavailable()) return inactive();

    // 1. The context of the cluster.
    p.progress('Finding the cluster');
    let contexts: LinkContextInfo[];
    try {
        contexts = (await p.linkContexts()) ?? [];
    } catch (err) {
        return fail('error', 'Could not read your contexts', errorText(err));
    }
    let reason = cancelled();
    if (reason) return stopped(reason);
    // A local button points at one named context in this session. Never let a
    // parsed link opt into that path or substitute another matching cluster.
    const local = source === 'local' && contexts.find(c => c.name === link.cluster.context);
    if (source === 'local' && !local) return fail('warning', 'Context unavailable', 'This context is no longer configured.');
    const resolved = local ? { ok: true as const, name: local.name, verified: true, reasons: [] } : await resolveContext(link.cluster, {
        contexts,
        probe: p.probe,
        search: p.search,
        cancelled: () => !!cancelled(),
    });
    reason = cancelled();
    if (reason) return stopped(reason);
    if (!resolved.ok) return fail('warning', 'Cluster not found', notFoundMessage(link, resolved));
    const name = resolved.name;
    if (link.cluster.context && name !== link.cluster.context) {
        notes.push(`It opened in your context "${name}"; the sender calls it "${link.cluster.context}".`);
    }
    if (!resolved.verified) {
        notes.push(`Kubikles could not confirm the cluster by its ID; it matched by ${resolved.reasons.join(' and ')}.`);
    }

    // Plugin availability can change while the cluster is being resolved.
    if (unavailable()) return inactive();

    // 2. Switch and wait until the context has loaded its namespaces.
    let from: string | null = null;
    if (p.currentContext() !== name) {
        from = p.currentContext();
        p.progress(`Connecting to ${name}`);
        const switched = await p.switchContext(name);
        if (!switched.ok) {
            return fail('error', 'Could not switch context', `Kubikles could not switch to context "${name}": ${switched.error ?? 'unknown error'}. Nothing changed.`);
        }
        changed = true;
        if (p.serverMode) notes.push('In server mode this changes the context for every connected browser.');
    }
    const connectBy = p.now() + CONNECT_TIMEOUT_MS;
    // The UI state shows a switch one render after switchContext resolves. Until then it shows
    // the old context and its connection error; they are not a change by the user.
    if (from !== null) await waitUntil(() => p.currentContext() !== from, CONNECT_TIMEOUT_MS);
    const ready = await waitUntil(() => p.readyContext() === name || !!p.connectionError() || p.currentContext() !== name, Math.max(0, connectBy - p.now()));
    reason = cancelled();
    if (reason) return stopped(reason);
    if (p.currentContext() !== name) {
        return fail('info', 'Kubikles link not opened', `The context changed to "${p.currentContext()}" while the link was opening.`);
    }
    if (p.connectionError()) return fail('error', 'Could not connect', `Kubikles could not connect to context "${name}": ${p.connectionError()}`);
    if (!ready) return fail('error', 'Could not connect', `Context "${name}" did not finish loading in ${CONNECT_TIMEOUT_MS / 1000} seconds.`);
    home = name;
    /** A stop by the user, the deadline, a newer link, or a context change; checked after every await. */
    const interrupted = (): FollowResult | null => {
        const why = cancelled();
        if (why) return stopped(why);
        if (left()) return fail('info', 'Kubikles link not opened', `The context changed to "${p.currentContext()}" while the link was opening.`);
        return null;
    };
    // A link without a context name (a cloud-shaped name is left out) says where it opened.
    const where = link.cluster.context ? '' : ` in context "${name}"`;

    // 3a. A context link keeps the current view. A custom resource view can be missing in the
    // other cluster, so it falls back to the pods.
    if (link.target === 'context') {
        if (p.activeView().startsWith('cr:')) {
            p.setActiveView('pods');
            changed = true;
        }
        return opened(`Context "${name}".`);
    }

    // Namespaces that do not exist here are left out, as the restore of a saved selection does.
    // An account that cannot list namespaces sees none: then nothing is left out.
    const known = p.availableNamespaces();
    const exists = (n: string) => n === '*' || known.length === 0 || known.includes(n);
    const showNamespace = (ns: string | undefined) => {
        if (!ns || !exists(ns)) return;
        const now = p.selectedNamespaces();
        if (now.includes('*') || now.includes(ns)) return;
        p.setNamespaces(prev => (prev.includes('*') || prev.includes(ns) ? prev : [...prev, ns]));
        changed = true;
    };

    // 3b. A view, possibly at a row.
    if (link.target === 'view') {
        if (unavailable()) return inactive();
        const target = view ?? p.activeView();
        const wanted = link.namespaces?.filter(exists) ?? [];
        if (wanted.length > 0) {
            p.setNamespaces(wanted);
            changed = true;
        }
        showNamespace(res?.namespace);
        let outcome: FocusOutcome | undefined;
        const wantsFocus = !!res || !!link.sort;
        if (wantsFocus) {
            void p.focusList({ view: target, context: name, sort: link.sort, target: res ? { uid: res.uid, name: res.name, namespace: res.namespace } : undefined, takeFocus: true, mayClearSearch: true })
                .then(o => { outcome = o; });
        }
        if (p.activeView() !== target) {
            p.setActiveView(target);
            changed = true;
        }
        if (!res) return opened(`The ${p.viewName(target)} of context "${name}".`);
        p.progress(`Looking for ${objectText(res)}`);
        const got = await waitUntil(() => outcome, FOCUS_TIMEOUT_MS);
        const halt = interrupted();
        if (halt) return halt;
        if (!got) return fail('warning', 'Row not found', `The ${p.viewName(target)} did not load in time.`);
        if (got.clearedSearch) notes.push(`Kubikles cleared the search "${got.clearedSearch}" because it hid the row.`);
        if (got.found) {
            if (got.recreated) notes.unshift(`${objectText(res)} was created again after the link was made; this is the current row.`);
            return opened(`${objectText(res)} in the ${p.viewName(target)}${where}.`);
        }
        return fail('warning', 'Row not found', withNotes(focusMessage(got, objectText(res), p.viewName(target))));
    }

    // 3c. A tab. Fetch the object first: a missing object then changes nothing.
    if (!res?.kind || !action || !view || !storeType) return fail('warning', 'Link not supported', 'The link does not say which object to open.');
    const obj = objectText(res);
    p.progress(`Opening ${obj}`);
    let object: unknown;
    let recreated = false;
    try {
        object = await p.fetchObject({ type: storeType, namespace: res.namespace ?? '', name: res.name, uid: res.uid });
    } catch (err) {
        const kind = classify(err);
        if (kind === 'replaced') {
            try {
                object = await p.fetchObject({ type: storeType, namespace: res.namespace ?? '', name: res.name });
                recreated = true;
            } catch (again) {
                if (classify(again) !== 'not-found') return fail('error', 'Could not load the object', `${obj}: ${errorText(again)}`);
                return fail('warning', `${res.kind} not found`, `${obj} does not exist in context "${name}". It may have been deleted.`);
            }
        } else if (kind === 'not-found') {
            return fail('warning', `${res.kind} not found`, `${obj} does not exist in context "${name}". It may have been deleted.`);
        } else if (kind === 'forbidden') {
            return fail('error', 'No access', `Your account cannot read ${res.kind} ${obj} in context "${name}".`);
        } else {
            return fail('error', 'Could not load the object', `${obj}: ${errorText(err)}`);
        }
    }
    const fetched = interrupted();
    if (fetched) return fetched;
    if (!object) return fail('warning', `${res.kind} not found`, `${obj} does not exist in context "${name}".`);
    if (recreated) {
        if (local || action === 'edit' || action === 'shell' || action === 'files') {
            return fail('warning', `${res.kind} was recreated`,
                `${obj} was deleted and created again after the link was made. Kubikles did not open the new object.`,
                { openCurrent: { ...link, resource: { ...res, uid: undefined } } });
        }
        notes.push(`${obj} was created again after the link was made; this is the current object.`);
    }

    showNamespace(res.namespace);
    void p.focusList({ view, context: name, target: { uid: res.uid, name: res.name, namespace: res.namespace } });
    if (p.activeView() !== view) {
        p.setActiveView(view);
        changed = true;
    }

    p.progress(`Opening the ${p.actionName(action)} tab`);
    const targetView = view;
    const targetAction = action;
    const opener = await waitUntil(() => {
        if (unavailable()) return 'inactive' as const;
        const list = p.mountedList();
        if (!list || list.view !== targetView || list.context !== name) return undefined;
        return p.getOpener(targetView, targetAction);
    }, OPENER_TIMEOUT_MS);
    const waited = interrupted();
    if (waited) return waited;
    if (opener === 'inactive' || unavailable()) return inactive();
    if (!opener) {
        const error = p.connectionError();
        if (error) return fail('error', 'Could not open the tab', `The ${p.viewName(view)} did not load: ${error}`);
        const list = p.mountedList();
        if (!list || list.view !== view) return fail('error', 'Could not open the tab', `The ${p.viewName(view)} did not load in time.`);
        return fail('warning', 'Link not supported', `Kubikles cannot open the ${p.actionName(action)} tab of ${res.kind} from a link.`);
    }

    if (action === 'details' && link.detailTab) {
        const key = detailTabKey(res.kind, view);
        if (key) {
            p.setDetailTab(key, link.detailTab);
            // The sub-tab is a saved choice of the user: "Go back" restores it.
            changed = true;
        }
    }
    const confirm = action === 'shell' || action === 'files';
    const intent: LinkIntent | null = link.container || confirm ? { container: link.container, confirm, context: name } : null;
    try {
        await p.open(opener, object, intent, intentKey(name, action, res.namespace, res.name));
    } catch (err) {
        return fail('error', 'Could not open the tab', `${obj}: ${errorText(err)}`);
    }
    return opened(`${p.describe(link)}${where}.`);
}

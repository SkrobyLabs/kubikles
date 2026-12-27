import { useEffect, useLayoutEffect, useRef } from 'react';
import { usePluginPages } from '~/plugins/pages';
import { useK8s, useNotification, useUI } from '~/context';
import type { AddNotificationParams, NotificationAction } from '~/context/NotificationContext';
import { CONTEXT_ACCESS_TIMES_KEY } from '~/context/K8sContext';
import { EventsOn } from 'wailsjs/runtime/runtime';
import { CancelLinkProbes, FindContextByClusterUID, GetLinkContexts, GetLinkIdentity, GetResourceObject, ProbeClusterUID } from 'wailsjs/go/app/App';
import { isInServerMode } from '~/lib/wailsjs-adapter/runtime/runtime';
import Logger from '~/utils/Logger';
import { ACTION_TEXT, buildLink, describeLink, parseLink, type LinkSpec } from '~/lib/links/codec';
import { captureAt, scopeSelector, type Captured } from '~/lib/links/capture';
import { detailTabKey, detailTabsForKind, isNamespacedView, isLinkableView, kindForView, viewLabel } from '~/lib/links/kinds';
import { getOpener, getTabLinkState, mountedList, setPendingIntent } from '~/lib/links/openers';
import { cancelListFocus, requestListFocus, type FocusOutcome } from '~/lib/links/listFocus';
import { errorText, followLink, type CancelReason, type FollowPorts, type FollowResult } from '~/lib/links/follow';
import type { LinkContextInfo } from '~/lib/links/match';
import { linkForTarget, type CopyPorts, type CopySnapshot, type LinkIdentityInfo } from '~/lib/links/copy';
import { clipboardReadBlocked, readClipboard, writeClipboardLater, ClipboardUnavailableError } from '~/lib/links/clipboard';
import { focusOwnsShortcut, isLinkShortcut, modalOpen } from '~/lib/links/shortcut';
import { setFollowing, setLinkHandlers } from '~/lib/links/bus';
import { focusUnlessTyping, shimmerElement } from '~/lib/shimmer';

/** A follow that takes longer than this stops. Each step has its own shorter limit too. */
const FOLLOW_DEADLINE_MS = 120_000;
/** Identities with a cluster ID are kept this long; identities without one, a short time. */
const IDENTITY_TTL_MS = 10 * 60_000;
const IDENTITY_NO_UID_TTL_MS = 30_000;
const COPY_TOAST_MS = 5000;
const RESULT_TOAST_MS = 9000;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

class NothingToLink extends Error {}

/** When the user last switched to each context; a broken entry counts as never. */
function contextAccessTimes(): Record<string, number> {
    try {
        const parsed = JSON.parse(localStorage.getItem(CONTEXT_ACCESS_TIMES_KEY) ?? '{}');
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}


/**
 * Kubikles links. Point at something (or focus it with the keyboard) and press Cmd/Ctrl+Shift+L:
 * a link to it goes to the clipboard. The open button, the command palette and the app menu open
 * the link in the clipboard: the right context, the view, the row of the list and the tab.
 *
 * The work itself is in lib/links (copy.ts and follow.ts); this component connects it to the
 * contexts, the clipboard, the backend and the toasts.
 */
export default function LinkController() {
    const k8s = useK8s();
    const ui = useUI();
    const { available, isActive } = usePluginPages();
    const { addNotification, updateNotification, removeNotification } = useNotification();
    const live = useRef({ k8s, ui, available, isActive, addNotification, updateNotification, removeNotification });
    useLayoutEffect(() => {
        live.current = { k8s, ui, available, isActive, addNotification, updateNotification, removeNotification };
    });

    // What the shortcut links: the element under the pointer, or the focused element when the
    // keyboard moved the focus last.
    const hover = useRef<{ el: Element | null; x: number; y: number } | null>(null);
    const lastInput = useRef<'pointer' | 'keyboard'>('pointer');
    const copyToast = useRef<number | null>(null);
    const run = useRef<{ reason: CancelReason | null } | null>(null);
    const identities = useRef(new Map<string, { until: number; value: Promise<LinkIdentityInfo> }>());

    // ---------------------------------------------------------------------------------------------
    // Identities
    // ---------------------------------------------------------------------------------------------

    const identity = (context: string): Promise<LinkIdentityInfo> => {
        const now = Date.now();
        const cached = identities.current.get(context);
        if (cached && cached.until > now) return cached.value;
        const entry = { until: now + IDENTITY_TTL_MS, value: Promise.resolve(GetLinkIdentity(context)) as Promise<LinkIdentityInfo> };
        entry.value.then(
            id => { if (!id?.uid) entry.until = Date.now() + IDENTITY_NO_UID_TTL_MS; },
            () => { if (identities.current.get(context) === entry) identities.current.delete(context); },
        );
        identities.current.set(context, entry);
        return entry.value;
    };

    // A changed kubeconfig can give a context name another cluster.
    useEffect(() => {
        identities.current.clear();
    }, [k8s.contexts]);

    // The identity of a context that finished loading is fetched at once, so a copy is quick.
    useEffect(() => {
        const ctx = k8s.readyContext;
        if (ctx) identity(ctx).catch(() => {});
        // identity reads refs only.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [k8s.readyContext]);

    // ---------------------------------------------------------------------------------------------
    // Input tracking
    // ---------------------------------------------------------------------------------------------

    useEffect(() => {
        const onPointer = (e: PointerEvent | WheelEvent) => {
            const h = hover.current;
            if (e.type !== 'pointermove' || !h || h.x !== e.clientX || h.y !== e.clientY) lastInput.current = 'pointer';
            hover.current = { el: e.target as Element | null, x: e.clientX, y: e.clientY };
        };
        const onLeave = () => {
            hover.current = null;
        };
        const onKeyNav = (e: KeyboardEvent) => {
            if (e.key === 'Tab' || e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') lastInput.current = 'keyboard';
        };
        const opts = { capture: true, passive: true } as const;
        window.addEventListener('pointermove', onPointer, opts);
        window.addEventListener('pointerdown', onPointer, opts);
        window.addEventListener('wheel', onPointer, opts);
        window.addEventListener('keydown', onKeyNav, opts);
        document.documentElement.addEventListener('mouseleave', onLeave);
        return () => {
            window.removeEventListener('pointermove', onPointer, opts);
            window.removeEventListener('pointerdown', onPointer, opts);
            window.removeEventListener('wheel', onPointer, opts);
            window.removeEventListener('keydown', onKeyNav, opts);
            document.documentElement.removeEventListener('mouseleave', onLeave);
        };
    }, []);

    const pointedElement = (): Element | null => {
        const active = document.activeElement;
        const focused = active && active !== document.body && captureAt(active).kind !== 'app' ? active : null;
        if (lastInput.current === 'keyboard' && focused) return focused;
        const h = hover.current;
        if (h) {
            // elementFromPoint covers a DOM that changed under a pointer that did not move.
            const atPoint = document.elementFromPoint(h.x, h.y);
            if (atPoint) return atPoint;
            if (h.el?.isConnected) return h.el;
        }
        return focused;
    };

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!isLinkShortcut(e)) return;
            // The editor and the terminal use the same keys; a dialog owns the keyboard.
            if (focusOwnsShortcut(document.activeElement) || modalOpen(document)) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.repeat) return;
            copy(captureAt(pointedElement()));
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
        // copy and pointedElement read refs only.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        const offCopy = EventsOn('kubikles-link:copy', () => copy(captureAt(pointedElement())));
        const offOpen = EventsOn('kubikles-link:open', () => openFromClipboard());
        const offHandlers = setLinkHandlers({
            openLocal: link => { void follow(link, undefined, 'local'); },
            openFromClipboard: () => openFromClipboard(),
            copyCurrent: () => copy({ kind: 'main', el: document.querySelector(scopeSelector('main')) ?? document.body }),
            copyTab: (tabId, anchor) => copy({ kind: 'tab', el: anchor ?? document.body, tabId }),
        });
        return () => {
            offCopy?.();
            offOpen?.();
            offHandlers();
        };
        // The handlers read refs only.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // A browser page that cannot read the clipboard (plain HTTP) receives a link that the user
    // pastes into the window. Pastes into text fields stay with the field.
    useEffect(() => {
        if (!clipboardReadBlocked()) return;
        const onPaste = (e: ClipboardEvent) => {
            const target = e.target as HTMLElement | null;
            if (target?.closest?.('input, textarea, [contenteditable=""], [contenteditable="true"], .monaco-editor, .xterm')) return;
            const parsed = parseLink(e.clipboardData?.getData('text/plain') ?? '');
            if (!parsed.ok) return;
            e.preventDefault();
            void follow(parsed.link);
        };
        window.addEventListener('paste', onPaste);
        return () => window.removeEventListener('paste', onPaste);
        // follow reads refs only.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Stop a running follow when the controller unmounts.
    useEffect(() => () => {
        if (run.current) run.current.reason = 'user';
        setFollowing(false);
    }, []);

    // ---------------------------------------------------------------------------------------------
    // Copy
    // ---------------------------------------------------------------------------------------------

    const notifyCopy = (params: AddNotificationParams) => {
        const { addNotification: add, removeNotification: remove } = live.current;
        if (copyToast.current !== null) remove(copyToast.current);
        copyToast.current = add({ copyable: false, duration: COPY_TOAST_MS, ...params });
    };

    const copyPorts: CopyPorts = {
        identity,
        isLinkableView,
        isNamespacedView,
        kindForView,
        viewName: view => viewLabel(view),
    };

    /** Copies the link of a captured target. Runs in the input event: the clipboard write starts at once. */
    function copy(c: Captured<Element>): void {
        const { k8s: k, ui: u } = live.current;
        // The state at the key press; nothing is read after the first await.
        const snap: CopySnapshot = {
            currentContext: k.currentContext,
            activeView: u.activeView,
            selectedNamespaces: [...k.selectedNamespaces],
            tabs: u.bottomTabs.map(t => ({ id: t.id, context: t.context, linkTarget: t.linkTarget })),
            tabState: Object.fromEntries(u.bottomTabs.map(t => [t.id, getTabLinkState(t.id)])),
            detailTab: (kind, view) => {
                const key = detailTabKey(kind, view);
                const first = detailTabsForKind(kind, view)[0];
                return key ? u.getDetailTab(key, first ?? '') || undefined : undefined;
            },
        };
        const mainPane = document.querySelector(scopeSelector('main'));
        const mainList = mainPane?.querySelector(scopeSelector('list')) ?? null;
        let target: Element | null = null;
        let message = '';
        let notes: string[] = [];
        const text = (async () => {
            const built = await linkForTarget(c, snap, copyPorts, mainList, mainPane);
            if ('error' in built) throw new NothingToLink(built.error);
            const out = buildLink(built.link);
            target = built.shimmer ?? (c.kind === 'tab' ? document.querySelector(scopeSelector('tab', c.tabId)) : null);
            message = describeLink(out.link);
            notes = [...built.warnings, ...out.drops];
            return out.text;
        })();
        writeClipboardLater(text).then(
            () => {
                shimmerElement(target);
                notifyCopy({
                    type: notes.length > 0 ? 'warning' : 'success',
                    title: 'Kubikles link copied',
                    message: [message, ...notes].join(' '),
                    duration: notes.length > 0 ? RESULT_TOAST_MS : COPY_TOAST_MS,
                });
                Logger.info('Kubikles link copied', { kind: c.kind, notes: notes.length }, 'ui');
            },
            err => {
                if (err instanceof NothingToLink) {
                    notifyCopy({ type: 'warning', title: 'Nothing to link', message: err.message });
                    return;
                }
                Logger.warn('Kubikles link not copied', { error: errorText(err) }, 'ui');
                notifyCopy({ type: 'error', title: 'Could not copy the Kubikles link', message: errorText(err), duration: RESULT_TOAST_MS });
            },
        );
    }

    // ---------------------------------------------------------------------------------------------
    // Open
    // ---------------------------------------------------------------------------------------------

    /** Reads the clipboard and opens the link in it. Runs in the input event: the read starts at once. */
    function openFromClipboard(): void {
        const notify = live.current.addNotification;
        readClipboard(true).then(
            text => {
                const parsed = parseLink(text);
                if (parsed.ok) {
                    void follow(parsed.link);
                    return;
                }
                // An empty clipboard is information; a damaged link and a failed read are warnings.
                const title = parsed.reason === 'none' ? 'No Kubikles link in the clipboard' : 'Kubikles link not opened';
                notify({ type: parsed.reason === 'none' || parsed.reason === 'newer' ? 'info' : 'warning', title, message: parsed.message, copyable: false });
            },
            err => {
                const message = err instanceof ClipboardUnavailableError ? err.message : `Kubikles could not read the clipboard: ${errorText(err)}`;
                notify({ type: 'warning', title: 'Could not read the clipboard', message, copyable: false });
            },
        );
    }

    async function waitFor(check: () => boolean, timeoutMs: number): Promise<boolean> {
        const until = Date.now() + timeoutMs;
        while (!check()) {
            if (Date.now() >= until) return false;
            await sleep(100);
        }
        return true;
    }

    async function goBack(before: Place): Promise<void> {
        const { k8s: k, ui: u, addNotification: notify } = live.current;
        if (k.currentContext !== before.context) {
            const from = k.currentContext;
            const switched = await k.switchContext(before.context);
            if (!switched.ok) {
                notify({ type: 'error', title: 'Could not go back', message: `Kubikles could not switch to context "${before.context}": ${switched.error ?? 'unknown error'}.` });
                return;
            }
            // The UI state shows the switch one render after switchContext resolves.
            await waitFor(() => live.current.k8s.currentContext !== from, 45_000);
            // The context brings back its own saved namespace selection.
            await waitFor(() => live.current.k8s.readyContext === before.context || live.current.k8s.currentContext !== before.context, 45_000);
            if (live.current.k8s.currentContext !== before.context) return;
        } else {
            k.setSelectedNamespaces(before.namespaces);
        }
        u.setActiveView(before.view);
        // '' (nothing was saved) goes back too: the panel then shows its default sub-tab again.
        for (const [key, tab] of Object.entries(before.detailTabs)) u.setDetailTab(key, tab);
    }

    /** Ports for one follow. before records the details sub-tabs it changes, for "Go back". */
    function followPorts(progress: (text: string) => void, before: Place): FollowPorts {
        const k = () => live.current.k8s;
        const u = () => live.current.ui;
        return {
            linkContexts: async () => {
                const used = contextAccessTimes();
                const contexts: LinkContextInfo[] = (await GetLinkContexts()) ?? [];
                return contexts.map(c => ({ ...c, lastUsed: Number(used[c.name]) || 0 }));
            },
            probe: async (name, allowExec) => (await ProbeClusterUID(name, allowExec)) ?? '',
            search: async (uid, skip) => FindContextByClusterUID(uid, skip),
            currentContext: () => k().currentContext,
            readyContext: () => k().readyContext,
            connectionError: () => {
                const e = k().connectionError;
                return e ? [e.title, e.message].filter(Boolean).join(': ') : null;
            },
            switchContext: name => k().switchContext(name),
            viewAvailable: view => live.current.available(view),
            pluginActive: id => live.current.isActive(id),
            activeView: () => u().activeView,
            setActiveView: view => u().setActiveView(view),
            setNamespaces: next => k().setSelectedNamespaces(next),
            availableNamespaces: () => k().namespaces ?? [],
            selectedNamespaces: () => k().selectedNamespaces ?? [],
            focusList: request => new Promise<FocusOutcome>(resolve => requestListFocus({ ...request, onResult: resolve })),
            mountedList,
            getOpener,
            fetchObject: ref => GetResourceObject(ref),
            setDetailTab: (key, tab) => {
                if (!(key in before.detailTabs)) before.detailTabs[key] = u().getDetailTab(key, '');
                u().setDetailTab(key, tab);
            },
            open: async (opener, object, intent, key) => {
                if (intent) setPendingIntent(key, intent);
                opener(object);
            },
            describe: describeLink,
            viewName: view => viewLabel(view),
            actionName: action => ACTION_TEXT[action].toLowerCase(),
            progress,
            log: (level, message, data) => (level === 'warn' ? Logger.warn(message, data, 'ui') : Logger.info(message, data, 'ui')),
            sleep,
            now: () => Date.now(),
            serverMode: isInServerMode(),
        };
    }

    /** Opens a link. from is the place before an earlier link of the same chain ("Open the current one"). */
    async function follow(link: LinkSpec, from?: Place, source: 'local' | 'shared' = 'shared'): Promise<void> {
        const { k8s: k, ui: u, addNotification: notify, updateNotification: update, removeNotification: remove } = live.current;
        // A new link replaces the one that is opening.
        if (run.current) {
            run.current.reason = 'replaced';
            cancelListFocus();
            CancelLinkProbes()?.catch?.(() => {});
        }
        const mine: { reason: CancelReason | null } = { reason: null };
        run.current = mine;
        setFollowing(true);

        const before: Place = { context: k.currentContext, view: u.activeView, namespaces: [...k.selectedNamespaces], detailTabs: {} };
        const description = describeLink(link);
        const stop = (reason: CancelReason) => {
            if (mine.reason) return;
            mine.reason = reason;
            cancelListFocus();
            CancelLinkProbes()?.catch?.(() => {});
        };
        const cancel: NotificationAction = { label: 'Cancel', onClick: () => stop('user') };
        const toast = notify({ type: 'info', title: 'Opening Kubikles link', message: description, duration: 0, action: cancel, copyable: false });
        // Each step goes to the log too, so a follow that fails half way can be traced.
        const progress = (text: string) => {
            Logger.info('Kubikles link step', { step: text }, 'ui');
            update(toast, { type: 'info', title: 'Opening Kubikles link', message: `${text}. ${description}`, duration: 0, action: cancel, copyable: false });
        };
        const deadline = setTimeout(() => stop('deadline'), FOLLOW_DEADLINE_MS);

        let result: FollowResult;
        try {
            // A follow from "Open the current one" records its sub-tab changes in the first place.
            result = await followLink(link, followPorts(progress, from ?? before), () => mine.reason, source);
        } catch (err) {
            Logger.warn('Kubikles link failed', { error: errorText(err) }, 'ui');
            result = { status: 'failed', type: 'error', title: 'Kubikles link not opened', message: errorText(err), changed: true };
        } finally {
            clearTimeout(deadline);
            remove(toast);
            if (run.current === mine) {
                run.current = null;
                setFollowing(false);
            }
        }
        // The link that replaced this one reports for itself.
        if (mine.reason === 'replaced') return;

        // "Go back" returns to where the user was before the first link of a chain: a follow that
        // "Open the current one" starts keeps that place.
        const origin = from ?? before;
        const actions: NotificationAction[] = [];
        if (result.openCurrent) {
            const current = result.openCurrent;
            actions.push({ label: 'Open the current one', onClick: () => { void follow(current, origin, source); } });
        }
        if ((result.changed || from) && origin.context) {
            actions.push({ label: 'Go back', onClick: () => { void goBack(origin); } });
        }
        // A failed follow can leave the UI half changed: its notice stays until the user closes it.
        const duration = result.status === 'opened' ? RESULT_TOAST_MS : 0;
        live.current.addNotification({ type: result.type, title: result.title, message: result.message, duration, action: actions.length > 0 ? actions : undefined, copyable: result.status !== 'opened' });
        if (result.status === 'opened' && link.target === 'tab') focusActiveTab();
    }

    return null;
}

/** Where the user was: the context, the view, the namespace selection and the details sub-tabs a follow changed. */
interface Place {
    context: string;
    view: string;
    namespaces: string[];
    /** Details sub-tab per key before the follow set it ('' when none was saved). */
    detailTabs: Record<string, string>;
}

/**
 * Moves the keyboard focus to the bottom tab a link opened, so a screen reader reads it. The tab
 * renders after the state update, so this waits two frames. A Connect step (LinkConfirm) keeps
 * the focus on its button.
 */
function focusActiveTab(): void {
    requestAnimationFrame(() => requestAnimationFrame(() => {
        if (document.activeElement?.closest('[data-testid="kubikles-link-confirm"]')) return;
        const tab = document.querySelector(`${scopeSelector('tab')}[role="tab"][aria-selected="true"]`);
        if (tab) focusUnlessTyping(tab);
    }));
}

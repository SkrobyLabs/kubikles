import { useEffect, useRef } from 'react';
import { useK8s, useNotification, useUI } from '~/context';
import { ClipboardSetText } from 'wailsjs/runtime/runtime';
import { FindContextByClusterUID, GetClusterIdentity, GetContextDetails, GetResourceObject } from 'wailsjs/go/main/App';
import Logger from '~/utils/Logger';
import { describeSquirt, encodeSquirt, viewText, type Squirt, type SquirtAction, type SquirtCluster } from '~/lib/squirt/codec';
import { captureAt, listState, type Captured } from '~/lib/squirt/capture';
import { detailTabKey, kindForView, storeTypeFor, viewForKind } from '~/lib/squirt/kinds';
import { getOpener, getTabShareState, setPendingContainer, type Opener } from '~/lib/squirt/openers';
import { resolveContext } from '~/lib/squirt/match';
import { setSquirtHandlers } from '~/lib/squirt/bus';
import { isShareShortcut, shimmerElement } from './squirtUi';

const CONNECT_TIMEOUT_MS = 45_000;
const OPENER_TIMEOUT_MS = 10_000;
const POLL_MS = 100;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, timeoutMs: number, cancelled: () => boolean): Promise<boolean> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
        if (cancelled()) return false;
        if (predicate()) return true;
        await sleep(POLL_MS);
    }
    return predicate();
}

// Cluster identities of contexts, per context. A failed lookup is not kept.
const identityCache = new Map<string, Promise<SquirtCluster>>();

function clusterIdentity(context: string): Promise<SquirtCluster> {
    let entry = identityCache.get(context);
    if (!entry) {
        entry = Promise.resolve(GetClusterIdentity(context))
            .then((id: any) => ({ context, cluster: id?.cluster || undefined, server: id?.server || undefined, uid: id?.uid || undefined }))
            .catch(() => {
                identityCache.delete(context);
                return { context };
            });
        identityCache.set(context, entry);
    }
    return entry;
}

/**
 * Kubikles links. Point at something and press Cmd/Ctrl+Shift+L: a link to it goes to the
 * clipboard. A link handed to followSquirt (the receive button) is followed: the right context,
 * the view, the row of the list and the tab.
 */
export default function SquirtController() {
    const k8s = useK8s();
    const ui = useUI();
    const { addNotification } = useNotification();
    const live = useRef({ k8s, ui, addNotification });
    live.current = { k8s, ui, addNotification };

    // The element under the pointer. Kept from pointer and wheel events; elementFromPoint covers
    // a DOM that changed under a pointer that did not move.
    const hover = useRef<{ el: Element | null; x: number; y: number } | null>(null);
    const followToken = useRef(0);

    useEffect(() => {
        const onPointer = (e: PointerEvent | WheelEvent) => {
            hover.current = { el: e.target as Element | null, x: e.clientX, y: e.clientY };
        };
        const onLeave = () => { hover.current = null; };
        window.addEventListener('pointermove', onPointer, { capture: true, passive: true });
        window.addEventListener('pointerover', onPointer, { capture: true, passive: true });
        window.addEventListener('wheel', onPointer, { capture: true, passive: true });
        document.documentElement.addEventListener('mouseleave', onLeave);
        return () => {
            window.removeEventListener('pointermove', onPointer, { capture: true } as any);
            window.removeEventListener('pointerover', onPointer, { capture: true } as any);
            window.removeEventListener('wheel', onPointer, { capture: true } as any);
            document.documentElement.removeEventListener('mouseleave', onLeave);
        };
    }, []);

    useEffect(() => {
        const hoveredElement = (): Element | null => {
            const h = hover.current;
            if (!h) return document.activeElement;
            if (h.el && h.el.isConnected) {
                const atPoint = document.elementFromPoint(h.x, h.y);
                return atPoint ?? h.el;
            }
            return document.elementFromPoint(h.x, h.y) ?? document.activeElement;
        };

        const onKey = (e: KeyboardEvent) => {
            if (!isShareShortcut(e)) return;
            const target = hoveredElement();
            // Monaco uses the same keys (select all matches). With the pointer on the focused
            // editor, the editor keeps them.
            const focusedEditor = document.activeElement?.closest('.monaco-editor');
            if (focusedEditor && target && focusedEditor.contains(target)) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.repeat) return;
            void shareCaptured(captureAt(target));
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, []);

    useEffect(() => setSquirtHandlers({
        follow: squirt => { void follow(squirt); },
        copyTab: (tabId, anchor) => {
            void shareCaptured({ kind: 'tab', el: (anchor as Element) ?? null as any, tabId });
        },
    }), []);

    // -----------------------------------------------------------------------------------------
    // Copy
    // -----------------------------------------------------------------------------------------

    async function buildSquirt(c: Captured<Element>): Promise<{ squirt: Squirt; flash: Element | null } | { error: string }> {
        const { k8s: k, ui: u } = live.current;
        const current = k.currentContext;
        const mainPane = document.querySelector('[data-ks="main"]');
        const viewSquirt = async (view: string, listEl: Element | null): Promise<Squirt> => ({
            target: 'view',
            cluster: await clusterIdentity(current),
            view,
            namespaces: k.selectedNamespaces,
            ...listState(listEl),
        });

        switch (c.kind) {
            case 'context':
                return { squirt: { target: 'context', cluster: await clusterIdentity(c.context) }, flash: c.el };
            case 'menu':
                return { squirt: await viewSquirt(c.view, null), flash: c.el };
            case 'list':
                return { squirt: await viewSquirt(u.activeView, c.el), flash: c.el };
            case 'row': {
                const squirt = await viewSquirt(u.activeView, c.list);
                squirt.resource = { kind: kindForView(u.activeView), name: c.row.name, namespace: c.row.namespace, uid: c.row.uid };
                return { squirt, flash: c.el };
            }
            case 'tab': {
                const tab = u.bottomTabs.find(t => t.id === c.tabId);
                const share = tab?.share;
                if (!tab || !share) return { error: 'This tab has no Kubikles link yet. Point at a row or a list to share it.' };
                const state = getTabShareState(tab.id);
                // A pod logs tab can show a sibling pod. Workload logs tabs pick their pod and
                // container on open, so their link names the workload only.
                const isPod = share.kind === 'Pod';
                const name = isPod && share.action === 'logs' && state?.pod ? state.pod : share.name;
                const squirt: Squirt = {
                    target: 'tab',
                    cluster: await clusterIdentity(tab.context || current),
                    view: share.view,
                    resource: { kind: share.kind, name, namespace: share.namespace },
                    action: share.action,
                };
                const container = state?.container ?? share.container;
                if (isPod && container && (share.action === 'shell' || share.action === 'logs' || share.action === 'files')) squirt.container = container;
                if (share.action === 'details') {
                    const key = detailTabKey(share.kind, share.view);
                    const sub = key ? u.getDetailTab(key, '') : '';
                    if (sub) squirt.detailTab = sub;
                }
                const header = document.querySelector(`[data-ks="tab"][data-ks-tab="${CSS.escape(tab.id)}"]`);
                return { squirt, flash: c.el ?? header };
            }
            case 'main':
            case 'app':
            default: {
                const listEl = mainPane?.querySelector('[data-ks="list"]') ?? null;
                return { squirt: await viewSquirt(u.activeView, listEl), flash: mainPane };
            }
        }
    }

    async function shareCaptured(c: Captured<Element>): Promise<void> {
        const notify = live.current.addNotification;
        try {
            const built = await buildSquirt(c);
            if ('error' in built) {
                notify({ type: 'warning', title: 'Nothing to link', message: built.error, duration: 5000 });
                return;
            }
            const text = encodeSquirt(built.squirt);
            await ClipboardSetText(text);
            shimmerElement(built.flash);
            notify({ type: 'success', title: 'Kubikles link copied', message: describeSquirt(built.squirt), duration: 4000 });
            Logger.info('Kubikles link copied', { target: built.squirt.target, view: built.squirt.view }, 'ui');
        } catch (err: any) {
            notify({ type: 'error', title: 'Could not copy the Kubikles link', message: String(err?.message ?? err) });
        }
    }

    // -----------------------------------------------------------------------------------------
    // Follow
    // -----------------------------------------------------------------------------------------

    async function waitForOpeners(keys: Array<[string, SquirtAction]>, cancelled: () => boolean): Promise<Opener | undefined> {
        let found: Opener | undefined;
        await waitFor(() => {
            for (const [kind, action] of keys) {
                found = getOpener(kind, action);
                if (found) return true;
            }
            return false;
        }, OPENER_TIMEOUT_MS, cancelled);
        return found;
    }

    function ensureNamespaceVisible(namespace: string | undefined): void {
        if (!namespace) return;
        const { k8s: k } = live.current;
        const sel = k.selectedNamespaces;
        if (sel.includes('*') || sel.includes(namespace)) return;
        k.setSelectedNamespaces([...sel, namespace]);
    }

    async function follow(s: Squirt): Promise<void> {
        const token = ++followToken.current;
        const cancelled = () => followToken.current !== token;
        const notify = live.current.addNotification;
        notify({ type: 'info', title: 'Opening Kubikles link', message: describeSquirt(s), duration: 3500 });

        // 1. The context of the cluster.
        let details: any[] = [];
        try {
            details = (await GetContextDetails()) || [];
        } catch (err: any) {
            notify({ type: 'error', title: 'Could not read your contexts', message: String(err?.message ?? err) });
            return;
        }
        const mismatched: string[] = [];
        const resolved = await resolveContext(s.cluster, {
            contexts: details.map(d => ({ name: d.name, cluster: d.cluster, server: d.server })),
            current: live.current.k8s.currentContext,
            clusterUid: async name => (await clusterIdentity(name)).uid ?? '',
            searchAll: async (uid, skip) => (await FindContextByClusterUID(uid, skip)) || '',
            onMismatch: name => mismatched.push(name),
        });
        if (cancelled()) return;
        if (!resolved && mismatched.length > 0) {
            notify({ type: 'warning', title: 'Cluster not found', message: `Your context "${mismatched[0]}" looks like the cluster of this link, but it reaches another cluster (the cluster UID differs). Add a context for the cluster of this link and try again.`, duration: 10000 });
            return;
        }
        if (!resolved) {
            const where = [s.cluster.context && `context "${s.cluster.context}"`, s.cluster.server, s.cluster.cluster].filter(Boolean).join(', ');
            notify({ type: 'warning', title: 'Cluster not found', message: `None of your contexts reaches the cluster of this link (${where}). Add it to your kubeconfig and try again.`, duration: 10000 });
            return;
        }

        const { k8s: k } = live.current;
        if (resolved.name !== k.currentContext) {
            await k.switchContext(resolved.name);
        }
        const connected = await waitFor(
            () => live.current.k8s.currentContext === resolved.name && !live.current.k8s.isConnecting,
            CONNECT_TIMEOUT_MS, cancelled,
        );
        if (cancelled()) return;
        if (!connected || live.current.k8s.connectionError) {
            notify({ type: 'error', title: 'Could not connect', message: `Kubikles could not connect to context "${resolved.name}".` });
            return;
        }
        if (resolved.verified !== 'match' && resolved.weak) {
            notify({ type: 'warning', title: 'Cluster not confirmed', message: `Opened in context "${resolved.name}" (${resolved.reasons.join(', ')}). Kubikles could not confirm that it is the same cluster.`, duration: 8000 });
        }

        const { ui: u, k8s: k2 } = live.current;

        // 2. A context link opens the default view.
        if (s.target === 'context') {
            u.setActiveView('pods');
            return;
        }

        // 3. A view, possibly at a row.
        const res = s.resource;
        if (s.target === 'view') {
            const view = s.view ?? u.activeView;
            if (s.namespaces) k2.setSelectedNamespaces(s.namespaces);
            if (res) ensureNamespaceVisible(res.namespace);
            u.requestListFocus({
                view,
                search: s.search,
                sort: s.sort,
                target: res ? { uid: res.uid, name: res.name, namespace: res.namespace } : undefined,
                onResult: found => {
                    if (!found && res) notify({ type: 'warning', title: 'Row not found', message: `${res.namespace ? `${res.namespace}/` : ''}${res.name} is not in the ${viewText(view)}. It may be gone or hidden by a column filter.`, duration: 8000 });
                },
            });
            u.setActiveView(view);
            return;
        }

        // 4. A tab: the list of the object, then the tab through the handler a click would use.
        if (!res?.kind) {
            notify({ type: 'warning', title: 'Link not supported', message: 'The link does not say which object to open.' });
            return;
        }
        const action: SquirtAction = s.action ?? 'details';
        const view = s.view ?? viewForKind(res.kind);
        if (!view) {
            notify({ type: 'warning', title: 'Link not supported', message: `Kubikles does not know where ${res.kind} objects are listed.` });
            return;
        }
        ensureNamespaceVisible(res.namespace);
        u.requestListFocus({ view, target: { uid: res.uid, name: res.name, namespace: res.namespace } });
        u.setActiveView(view);

        const keys: Array<[string, SquirtAction]> = action === 'details' ? [[`@list:${view}`, 'details'], [res.kind, 'details']] : [[res.kind, action]];
        const opener = await waitForOpeners(keys, cancelled);
        if (cancelled()) return;
        if (!opener) {
            notify({ type: 'warning', title: 'Link not supported', message: `Kubikles cannot open the ${action} tab of ${res.kind} from a link.` });
            return;
        }
        const type = storeTypeFor(res.kind, view);
        if (!type) {
            notify({ type: 'warning', title: 'Link not supported', message: `Kubikles cannot look up ${res.kind} objects.` });
            return;
        }
        let object: any;
        try {
            object = await GetResourceObject({ type, namespace: res.namespace ?? '', name: res.name, uid: res.uid } as any);
        } catch {
            try {
                // The object can have been recreated under the same name since the link was made.
                object = await GetResourceObject({ type, namespace: res.namespace ?? '', name: res.name } as any);
                if (res.uid) notify({ type: 'info', title: 'Object recreated', message: `${res.name} was recreated since the link was made; Kubikles opened the current one.`, duration: 6000 });
            } catch (err: any) {
                notify({ type: 'warning', title: `${res.kind} not found`, message: `${res.namespace ? `${res.namespace}/` : ''}${res.name}: ${String(err?.message ?? err)}`, duration: 8000 });
                return;
            }
        }
        if (cancelled() || !object) return;
        if (action === 'details' && s.detailTab) {
            const key = detailTabKey(res.kind, view);
            if (key) u.setDetailTab(key, s.detailTab);
        }
        if (s.container) setPendingContainer(action, res.namespace, res.name, s.container);
        opener(object);
    }

    return null;
}

/**
 * Builds the Kubikles link for what the user points at. Plain code: the caller takes a snapshot
 * of the UI state at the key press and passes the backend through ports, so tests need no DOM.
 */

import type { LinkAction, LinkCluster, LinkSpec } from './codec';
import { listSort, type Captured, type ElementLike } from './capture';
import type { TabLinkState } from './openers';
import type { TabLinkTarget } from './tabLink';

/** The cluster identity of a context as the backend gives it (GetLinkIdentity). */
export interface LinkIdentityInfo {
    context: string;
    serverKey?: string;
    clusterKey?: string;
    uid?: string;
    /** ok | forbidden | unreachable | skipped */
    uidStatus?: string;
}

/** The UI state at the moment of the key press. Neither this nor the DOM is read after the first await. */
export interface CopySnapshot {
    currentContext: string;
    activeView: string;
    selectedNamespaces: string[];
    tabs: Array<{ id: string; context?: string | null; linkTarget?: TabLinkTarget }>;
    tabState: Record<string, TabLinkState | undefined>;
    /** The remembered details sub-tab per key, or the default of the kind. */
    detailTab: (kind: string, view: string) => string | undefined;
}

export interface CopyPorts {
    identity(context: string): Promise<LinkIdentityInfo>;
    isLinkableView(view: string): boolean;
    isNamespacedView(view: string): boolean;
    kindForView(view: string): string | undefined;
    viewName(view: string): string;
}

export type BuiltLink<E extends ElementLike> =
    | { link: LinkSpec; shimmer: E | null; warnings: string[] }
    | { error: string };

function uidWarning(id: LinkIdentityInfo): string | undefined {
    if (id.uid) return undefined;
    switch (id.uidStatus) {
        case 'forbidden':
            return 'Your account cannot read the kube-system namespace, so the link has no cluster ID. The receiver needs a context with the same API server.';
        case 'skipped':
            return 'The link has no cluster ID: this context logs in through a plugin, and Kubikles does not start a login to copy a link.';
        default:
            return 'The cluster did not answer, so the link has no cluster ID. The receiver needs a context with the same API server.';
    }
}

const PER_POD_ACTIONS: LinkAction[] = ['shell', 'logs', 'files'];

/**
 * aws eks update-kubeconfig and gcloud get-credentials name contexts after the cluster ARN or id.
 * Such a name tells what the digests hide (account, project, region), so the link leaves it out.
 */
const PROVIDER_CONTEXT_RE = /^(arn:aws[a-z-]*:eks:|gke_)/;

/** The context name a link may carry: '' for a name with a provider shape. */
export function contextForLink(name: string): string {
    return PROVIDER_CONTEXT_RE.test(name) ? '' : name;
}

/** The built-in test cluster of development builds. It exists on one machine only. */
export const DEBUG_CLUSTER_CONTEXT = 'debug-cluster';

/**
 * The link for a captured target. mainList is the list element of the main view (for its sort),
 * mainPane the element to shimmer for a link to the whole view.
 */
export async function linkForTarget<E extends ElementLike>(
    c: Captured<E>,
    snap: CopySnapshot,
    ports: CopyPorts,
    mainList: E | null,
    mainPane: E | null,
): Promise<BuiltLink<E>> {
    const warnings: string[] = [];
    const linkedContext = c.kind === 'context' ? c.context : c.kind === 'tab' ? snap.tabs.find(t => t.id === c.tabId)?.context || snap.currentContext : snap.currentContext;
    if (!linkedContext) return { error: 'Connect to a context first.' };
    if (linkedContext === DEBUG_CLUSTER_CONTEXT) return { error: 'The debug cluster exists only in this Kubikles, so a link to it cannot be opened anywhere else.' };
    const cluster = async (context: string): Promise<LinkCluster> => {
        const id = await ports.identity(context);
        const w = uidWarning(id);
        if (w) warnings.push(w);
        const name = contextForLink(id.context || context);
        if (!name) warnings.push('The link leaves out the context name, because it holds the cloud account and region of the cluster.');
        return {
            context: name,
            serverKey: id.serverKey || undefined,
            clusterKey: id.clusterKey || undefined,
            uid: id.uid || undefined,
        };
    };
    const viewLink = async (view: string, list: E | null, shimmer: E | null): Promise<BuiltLink<E>> => {
        if (!ports.isLinkableView(view)) {
            return { error: `Kubikles cannot link the ${ports.viewName(view)}: it shows something that a link cannot describe.` };
        }
        // The DOM is read before the first await: a click meanwhile must not change the link.
        const sort = listSort(list);
        const link: LinkSpec = { target: 'view', cluster: await cluster(snap.currentContext), view };
        if (ports.isNamespacedView(view)) link.namespaces = [...snap.selectedNamespaces];
        if (sort) link.sort = sort;
        return { link, shimmer, warnings };
    };

    switch (c.kind) {
        case 'context':
            return { link: { target: 'context', cluster: await cluster(c.context) }, shimmer: c.el, warnings };
        case 'menu':
            return viewLink(c.view, null, c.el);
        case 'list':
            return viewLink(snap.activeView, c.el, c.el);
        case 'row': {
            const view = snap.activeView;
            if (!ports.isLinkableView(view)) return viewLink(view, c.list, c.el);
            const sort = listSort(c.list);
            const link: LinkSpec = { target: 'view', cluster: await cluster(snap.currentContext), view };
            // A row link needs the namespace of its row, not the sender's whole selection.
            if (ports.isNamespacedView(view) && c.row.namespace) link.namespaces = [c.row.namespace];
            if (sort) link.sort = sort;
            link.resource = { kind: ports.kindForView(view), name: c.row.name, namespace: c.row.namespace, uid: c.row.uid };
            return { link, shimmer: c.el, warnings };
        }
        case 'tab': {
            const tab = snap.tabs.find(t => t.id === c.tabId);
            const target = tab?.linkTarget;
            if (!tab || !target) return { error: 'Kubikles cannot link this tab. Point at a row or a list instead.' };
            const state = snap.tabState[tab.id];
            const isPod = target.kind === 'Pod';
            // A pod logs tab can show a sibling pod. Workload logs tabs pick their pod and container
            // when they open, so their link names the workload only.
            const name = isPod && target.action === 'logs' && state?.pod ? state.pod : target.name;
            const link: LinkSpec = {
                target: 'tab',
                cluster: await cluster(tab.context || snap.currentContext),
                view: target.view,
                resource: { kind: target.kind, name, namespace: target.namespace },
                action: target.action,
            };
            const container = state?.container ?? target.container;
            if (isPod && container && PER_POD_ACTIONS.includes(target.action)) link.container = container;
            if (target.action === 'details') {
                const sub = snap.detailTab(target.kind, target.view);
                if (sub) link.detailTab = sub;
            }
            return { link, shimmer: c.el, warnings };
        }
        case 'main':
        case 'app':
        default:
            return viewLink(snap.activeView, mainList, mainPane);
    }
}

/**
 * Kinds and views for Kubikles links.
 *
 * Each built-in kind has one list view, one store type (the type GetResourceObject takes) and a
 * scope. Custom resources carry their place in the view id: cr:<group>:<version>:<plural>:<Kind>:<namespaced>.
 * A link can name only the views in this file: built-in views that need no extra parameters, and
 * custom resource views with a valid id.
 *
 * All lookups use Map or Set, so a key such as "__proto__" or "constructor" is never a kind.
 */

import { ALL_MENU_ITEMS } from '../../constants/menuStructure';

export type LinkAction = 'details' | 'edit' | 'deps' | 'logs' | 'shell' | 'files';

export const LINK_ACTIONS: readonly LinkAction[] = ['details', 'edit', 'deps', 'logs', 'shell', 'files'];

export interface KindPlace {
    kind: string;
    view: string;
    storeType: string;
    namespaced: boolean;
}

/** The built-in kinds that a link can name. */
export const BUILTIN_KINDS: readonly KindPlace[] = Object.freeze([
    { kind: 'Pod', view: 'pods', storeType: 'pods', namespaced: true },
    { kind: 'Deployment', view: 'deployments', storeType: 'deployments', namespaced: true },
    { kind: 'StatefulSet', view: 'statefulsets', storeType: 'statefulsets', namespaced: true },
    { kind: 'DaemonSet', view: 'daemonsets', storeType: 'daemonsets', namespaced: true },
    { kind: 'ReplicaSet', view: 'replicasets', storeType: 'replicasets', namespaced: true },
    { kind: 'Job', view: 'jobs', storeType: 'jobs', namespaced: true },
    { kind: 'CronJob', view: 'cronjobs', storeType: 'cronjobs', namespaced: true },
    { kind: 'Node', view: 'nodes', storeType: 'nodes', namespaced: false },
    { kind: 'Namespace', view: 'namespaces', storeType: 'namespaces', namespaced: false },
    { kind: 'Event', view: 'events', storeType: 'events', namespaced: true },
    { kind: 'Service', view: 'services', storeType: 'services', namespaced: true },
    { kind: 'Ingress', view: 'ingresses', storeType: 'ingresses', namespaced: true },
    { kind: 'IngressClass', view: 'ingressclasses', storeType: 'ingressclasses', namespaced: false },
    { kind: 'NetworkPolicy', view: 'networkpolicies', storeType: 'networkpolicies', namespaced: true },
    { kind: 'Endpoints', view: 'endpoints', storeType: 'endpoints', namespaced: true },
    { kind: 'EndpointSlice', view: 'endpointslices', storeType: 'endpointslices', namespaced: true },
    { kind: 'ConfigMap', view: 'configmaps', storeType: 'configmaps', namespaced: true },
    { kind: 'Secret', view: 'secrets', storeType: 'secrets', namespaced: true },
    { kind: 'HorizontalPodAutoscaler', view: 'hpas', storeType: 'hpas', namespaced: true },
    { kind: 'PodDisruptionBudget', view: 'pdbs', storeType: 'pdbs', namespaced: true },
    { kind: 'ResourceQuota', view: 'resourcequotas', storeType: 'resourcequotas', namespaced: true },
    { kind: 'LimitRange', view: 'limitranges', storeType: 'limitranges', namespaced: true },
    { kind: 'Lease', view: 'leases', storeType: 'leases', namespaced: true },
    { kind: 'PersistentVolumeClaim', view: 'pvcs', storeType: 'persistentvolumeclaims', namespaced: true },
    { kind: 'PersistentVolume', view: 'pvs', storeType: 'persistentvolumes', namespaced: false },
    { kind: 'StorageClass', view: 'storageclasses', storeType: 'storageclasses', namespaced: false },
    { kind: 'CSIDriver', view: 'csidrivers', storeType: 'csidrivers', namespaced: false },
    { kind: 'CSINode', view: 'csinodes', storeType: 'csinodes', namespaced: false },
    { kind: 'ServiceAccount', view: 'serviceaccounts', storeType: 'serviceaccounts', namespaced: true },
    { kind: 'Role', view: 'roles', storeType: 'roles', namespaced: true },
    { kind: 'ClusterRole', view: 'clusterroles', storeType: 'clusterroles', namespaced: false },
    { kind: 'RoleBinding', view: 'rolebindings', storeType: 'rolebindings', namespaced: true },
    { kind: 'ClusterRoleBinding', view: 'clusterrolebindings', storeType: 'clusterrolebindings', namespaced: false },
    { kind: 'ValidatingWebhookConfiguration', view: 'validatingwebhooks', storeType: 'validatingwebhookconfigurations', namespaced: false },
    { kind: 'MutatingWebhookConfiguration', view: 'mutatingwebhooks', storeType: 'mutatingwebhookconfigurations', namespaced: false },
    { kind: 'PriorityClass', view: 'priorityclasses', storeType: 'priorityclasses', namespaced: false },
    { kind: 'CustomResourceDefinition', view: 'crds', storeType: 'crds', namespaced: false },
].map(p => Object.freeze(p)));

const BY_KIND = new Map<string, KindPlace>(BUILTIN_KINDS.map(p => [p.kind, p]));
const BY_VIEW = new Map<string, KindPlace>(BUILTIN_KINDS.map(p => [p.view, p]));

/**
 * Built-in views without a kind that render without extra parameters. A link to one of them
 * opens the view and nothing else.
 */
const PLAIN_VIEWS: ReadonlySet<string> = new Set([
    'metrics-overview', 'metrics-settings', 'portforwards', 'ingressforwards', 'helmreleases', 'helmrepos', 'issue-detector', 'scratchpad',
]);

/**
 * Menu views that a link must not name. The diagnostic views take their input from
 * the current diagnostic shortcut and show nothing useful without it. The embedded browser shows a
 * URL of the sender.
 */
export const REFUSED_VIEWS: ReadonlySet<string> = new Set([
    'flow-timeline', 'multi-log-viewer', 'resource-diff', 'rbac-checker', 'embedded-browser',
]);

/** Labels for views whose menu label needs its section to make sense alone. */
const VIEW_TITLES = new Map<string, string>([
    ['metrics-overview', 'Metrics Overview'],
    ['metrics-settings', 'Metrics Settings'],
    ['helmreleases', 'Helm Releases'],
    ['helmrepos', 'Helm Chart Sources'],
    ['crds', 'Custom Resource Definitions'],
]);

// ---------------------------------------------------------------------------------------------
// Custom resource views
// ---------------------------------------------------------------------------------------------

export interface CrViewInfo {
    group: string;
    version: string;
    plural: string;
    kind: string;
    namespaced: boolean;
}

/** A DNS-1123 label: lower-case letters, digits and '-', 1-63 characters. */
export const DNS_LABEL_RE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
/** A Kind as the API shows it. Kinds with '-' (allowed but never seen) are not supported. */
export const KIND_RE = /^[A-Za-z][A-Za-z0-9]{0,62}$/;

/** A DNS-1123 subdomain: dot-separated DNS labels, 1-253 characters. */
export function isDnsSubdomain(value: string): boolean {
    if (value.length < 1 || value.length > 253) return false;
    return value.split('.').every(label => DNS_LABEL_RE.test(label));
}

// The five parts after `cr:`, or undefined when the id does not have that shape.
function crParts(view: string | undefined): string[] | undefined {
    if (typeof view !== 'string' || !view.startsWith('cr:')) return undefined;
    const p = view.split(':');
    return p.length === 6 ? p.slice(1) : undefined;
}

/**
 * The parts of a custom resource view id (`cr:<group>:<version>:<plural>:<Kind>:<true|false>`),
 * checked for shape only. The app routes with this; a link uses parseCrView, which also checks
 * each part.
 */
export function splitCrView(view: string | undefined): CrViewInfo | undefined {
    const p = crParts(view);
    if (!p) return undefined;
    const [group, version, plural, kind, scope] = p;
    return { group, version, plural, kind, namespaced: scope === 'true' };
}

/** The parts of a custom resource view id, or undefined when the id is not valid for a link. */
export function parseCrView(view: string | undefined): CrViewInfo | undefined {
    const p = crParts(view);
    if (!p) return undefined;
    const [group, version, plural, kind, scope] = p;
    if (!isDnsSubdomain(group)) return undefined;
    if (!DNS_LABEL_RE.test(version) || !DNS_LABEL_RE.test(plural)) return undefined;
    if (!KIND_RE.test(kind)) return undefined;
    if (scope !== 'true' && scope !== 'false') return undefined;
    return { group, version, plural, kind, namespaced: scope === 'true' };
}

/** The view id of a custom resource list (the form the sidebar uses). */
export function crViewId(info: CrViewInfo): string {
    return `cr:${info.group}:${info.version}:${info.plural}:${info.kind}:${info.namespaced}`;
}

// ---------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------

/** True for a view a link can name: an allowed built-in view or a valid custom resource view. */
export function isLinkableView(view: unknown): view is string {
    if (typeof view !== 'string') return false;
    if (BY_VIEW.has(view) || PLAIN_VIEWS.has(view)) return true;
    return parseCrView(view) !== undefined;
}

/** The Kind a list view shows, or undefined for a view without a kind. */
export function kindForView(view: string | undefined): string | undefined {
    if (typeof view !== 'string') return undefined;
    const place = BY_VIEW.get(view);
    if (place) return place.kind;
    return parseCrView(view)?.kind;
}

const BY_TYPE: ReadonlyMap<string, string> = new Map(
    BUILTIN_KINDS.flatMap(p => [[p.kind.toLowerCase(), p.kind], [p.view, p.kind], [p.storeType, p.kind]] as Array<[string, string]>),
);

/** A built-in Kind from a resource type word ('pod', 'pods', 'Pod', 'networkpolicy'), or undefined. */
export function kindForResourceType(type: string | undefined): string | undefined {
    return typeof type === 'string' ? BY_TYPE.get(type.toLowerCase()) : undefined;
}

/** The list view of a built-in kind. Custom resources have no default view. */
export function viewForKind(kind: string | undefined): string | undefined {
    return typeof kind === 'string' ? BY_KIND.get(kind)?.view : undefined;
}

/** The type GetResourceObject takes for the objects of a list view. */
export function storeTypeForView(view: string | undefined): string | undefined {
    if (typeof view !== 'string') return undefined;
    const place = BY_VIEW.get(view);
    if (place) return place.storeType;
    const cr = parseCrView(view);
    return cr ? `crd:${cr.group}/${cr.version}/${cr.plural}` : undefined;
}

/** True when the view lists namespaced objects (and so uses the namespace selection). */
export function isNamespacedView(view: string | undefined): boolean {
    if (typeof view !== 'string') return false;
    const place = BY_VIEW.get(view);
    if (place) return place.namespaced;
    return parseCrView(view)?.namespaced ?? false;
}

/** A human label for a view: "Pods", "PVCs", "Metrics Overview", "Certificate list". */
export function viewLabel(view: string | undefined): string {
    if (typeof view !== 'string' || view === '') return 'Current view';
    const title = VIEW_TITLES.get(view);
    if (title) return title;
    if (Object.prototype.hasOwnProperty.call(ALL_MENU_ITEMS, view)) return ALL_MENU_ITEMS[view].label;
    const cr = parseCrView(view);
    if (cr) return `${cr.kind} list`;
    return view;
}

// ---------------------------------------------------------------------------------------------
// Actions and details sub-tabs
// ---------------------------------------------------------------------------------------------

/** The tabs of hooks/useBaseResourceActions.tsx. */
const BASE_ACTIONS: readonly LinkAction[] = ['details', 'edit', 'deps'];
/**
 * Kinds whose links open other tabs than the base ones. Each list is a subset of the openers the
 * hooks of the kind register (useLinkOpener; kinds.test.ts checks this against the sources), so a
 * link never names a tab that cannot open.
 */
const OWN_ACTIONS: ReadonlyMap<string, readonly LinkAction[]> = new Map<string, readonly LinkAction[]>([
    // A Secret link never opens an editor, which would show the values: only the dependencies.
    ['Secret', ['deps']],
    // No details panel: a row click and an edit link open the key-value editor.
    ['ConfigMap', ['edit', 'deps']],
    ['IngressClass', ['details', 'edit']],
    ['CustomResourceDefinition', ['edit']],
    // Their hooks have no dependency graph (hasDependencies: false).
    ['Node', ['details', 'edit', 'shell']],
    ['Namespace', ['details', 'edit']],
    ['Event', ['details', 'edit']],
    ['StorageClass', ['details', 'edit']],
]);
/** The tabs of features/customresources/instances/useCustomResourceActions.tsx. */
const CUSTOM_RESOURCE_ACTIONS: readonly LinkAction[] = ['details', 'edit'];
const LOG_KINDS: ReadonlySet<string> = new Set(['Pod', 'Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'CronJob']);
const SHELL_KINDS: ReadonlySet<string> = new Set(['Pod', 'Node']);
const FILES_KINDS: ReadonlySet<string> = new Set(['Pod']);

/**
 * The tab actions a link can open for objects of a kind. A custom resource view gets the custom
 * resource actions only, also when its Kind has the name of a built-in kind.
 */
export function actionsForKind(kind: string | undefined, view?: string): readonly LinkAction[] {
    if (typeof kind !== 'string' || !KIND_RE.test(kind)) return [];
    if (parseCrView(view) || !BY_KIND.has(kind)) return CUSTOM_RESOURCE_ACTIONS;
    const own = OWN_ACTIONS.get(kind);
    if (own) return own;
    const out: LinkAction[] = [...BASE_ACTIONS];
    if (LOG_KINDS.has(kind)) out.push('logs');
    if (SHELL_KINDS.has(kind)) out.push('shell');
    if (FILES_KINDS.has(kind)) out.push('files');
    return out;
}

/** True when a container name goes with this kind and action. */
export function takesContainer(kind: string | undefined, action: LinkAction | undefined, view?: string): boolean {
    if (kind !== 'Pod' || parseCrView(view)) return false;
    return action === 'logs' || action === 'shell' || action === 'files';
}

/** Sub-tab ids of the details panels (the TAB_* constants of components/shared/*Details.tsx). */
const DETAIL_TABS = new Map<string, readonly string[]>([
    ['Pod', ['basic', 'volumes', 'containers', 'events', 'metrics']],
    ['Deployment', ['basic', 'events', 'metrics']],
    ['StatefulSet', ['basic', 'events', 'metrics']],
    ['DaemonSet', ['basic', 'events', 'metrics']],
    ['ReplicaSet', ['basic', 'events', 'metrics']],
    ['Job', ['basic', 'events']],
    ['CronJob', ['basic', 'events']],
    ['Node', ['basic', 'metrics', 'diagnostics']],
    ['Namespace', ['basic', 'metrics']],
]);
const CUSTOM_RESOURCE_DETAIL_TABS: readonly string[] = ['basic', 'events'];
const NO_TABS: readonly string[] = [];

/** The details sub-tabs a link can select for objects of a kind (in a view). */
export function detailTabsForKind(kind: string | undefined, view?: string): readonly string[] {
    if (parseCrView(view)) return CUSTOM_RESOURCE_DETAIL_TABS;
    return (typeof kind === 'string' && DETAIL_TABS.get(kind)) || NO_TABS;
}

/** The key the details panels of this kind use for their remembered sub-tab (UIContext detail tabs). */
export function detailTabKey(kind: string | undefined, view: string | undefined): string | undefined {
    if (parseCrView(view)) return 'customresource';
    return kind ? kind.toLowerCase() : undefined;
}

// ---------------------------------------------------------------------------------------------
// Tab metadata
// ---------------------------------------------------------------------------------------------

/** Labels in tab metadata ('Network Policy') to Kind ('NetworkPolicy'). */
export function normalizeKind(label: string | undefined): string | undefined {
    if (!label) return undefined;
    const kind = label.replace(/\s+/g, '');
    return KIND_RE.test(kind) ? kind : undefined;
}

/** Tab action labels (BottomTab.actionLabel) to link actions. A tab without a label is read from its id (tabLink.ts). */
export function actionFromLabel(label: string): LinkAction | undefined {
    switch (label) {
        case 'Edit': return 'edit';
        case 'Deps': return 'deps';
        case 'Logs': return 'logs';
        case 'Shell': return 'shell';
        case 'Files': return 'files';
        default: return undefined;
    }
}

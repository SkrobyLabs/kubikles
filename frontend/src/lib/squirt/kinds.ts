/**
 * Where each kind lives in the UI: the list view that shows it and the store type the object
 * lookup (GetResourceObject) takes. Custom resources carry their view id (cr:...) instead.
 */

import type { SquirtAction } from './codec';

interface KindPlace {
    view: string;
    storeType: string;
}

const PLACES: Record<string, KindPlace> = {
    Pod: { view: 'pods', storeType: 'pods' },
    Deployment: { view: 'deployments', storeType: 'deployments' },
    StatefulSet: { view: 'statefulsets', storeType: 'statefulsets' },
    DaemonSet: { view: 'daemonsets', storeType: 'daemonsets' },
    ReplicaSet: { view: 'replicasets', storeType: 'replicasets' },
    Job: { view: 'jobs', storeType: 'jobs' },
    CronJob: { view: 'cronjobs', storeType: 'cronjobs' },
    Node: { view: 'nodes', storeType: 'nodes' },
    Namespace: { view: 'namespaces', storeType: 'namespaces' },
    Event: { view: 'events', storeType: 'events' },
    Service: { view: 'services', storeType: 'services' },
    Ingress: { view: 'ingresses', storeType: 'ingresses' },
    IngressClass: { view: 'ingressclasses', storeType: 'ingressclasses' },
    NetworkPolicy: { view: 'networkpolicies', storeType: 'networkpolicies' },
    Endpoints: { view: 'endpoints', storeType: 'endpoints' },
    EndpointSlice: { view: 'endpointslices', storeType: 'endpointslices' },
    ConfigMap: { view: 'configmaps', storeType: 'configmaps' },
    Secret: { view: 'secrets', storeType: 'secrets' },
    HorizontalPodAutoscaler: { view: 'hpas', storeType: 'hpas' },
    PodDisruptionBudget: { view: 'pdbs', storeType: 'pdbs' },
    ResourceQuota: { view: 'resourcequotas', storeType: 'resourcequotas' },
    LimitRange: { view: 'limitranges', storeType: 'limitranges' },
    Lease: { view: 'leases', storeType: 'leases' },
    PersistentVolumeClaim: { view: 'pvcs', storeType: 'persistentvolumeclaims' },
    PersistentVolume: { view: 'pvs', storeType: 'persistentvolumes' },
    StorageClass: { view: 'storageclasses', storeType: 'storageclasses' },
    CSIDriver: { view: 'csidrivers', storeType: 'csidrivers' },
    CSINode: { view: 'csinodes', storeType: 'csinodes' },
    ServiceAccount: { view: 'serviceaccounts', storeType: 'serviceaccounts' },
    Role: { view: 'roles', storeType: 'roles' },
    ClusterRole: { view: 'clusterroles', storeType: 'clusterroles' },
    RoleBinding: { view: 'rolebindings', storeType: 'rolebindings' },
    ClusterRoleBinding: { view: 'clusterrolebindings', storeType: 'clusterrolebindings' },
    ValidatingWebhookConfiguration: { view: 'validatingwebhooks', storeType: 'validatingwebhookconfigurations' },
    MutatingWebhookConfiguration: { view: 'mutatingwebhooks', storeType: 'mutatingwebhookconfigurations' },
    PriorityClass: { view: 'priorityclasses', storeType: 'priorityclasses' },
    CustomResourceDefinition: { view: 'crds', storeType: 'crds' },
};

/** The Kind a list view shows, for links to a row of it. */
export function kindForView(view: string | undefined): string | undefined {
    if (!view) return undefined;
    const cr = parseCRView(view);
    if (cr) return cr.kind;
    for (const [kind, place] of Object.entries(PLACES)) if (place.view === view) return kind;
    return undefined;
}

/** Labels in tab metadata ('Network Policy') to Kind ('NetworkPolicy'). */
export function normalizeKind(label: string | undefined): string | undefined {
    if (!label) return undefined;
    const kind = label.replace(/\s+/g, '');
    return /^[A-Za-z][A-Za-z0-9]*$/.test(kind) ? kind : undefined;
}

export function viewForKind(kind: string | undefined): string | undefined {
    return kind ? PLACES[kind]?.view : undefined;
}

export interface CRViewInfo {
    group: string;
    version: string;
    plural: string;
    kind: string;
    namespaced: boolean;
}

export function parseCRView(view: string | undefined): CRViewInfo | null {
    if (!view?.startsWith('cr:')) return null;
    const p = view.split(':');
    if (p.length !== 6) return null;
    return { group: p[1], version: p[2], plural: p[3], kind: p[4], namespaced: p[5] === 'true' };
}

/** The type GetResourceObject takes for objects of this kind (shown in this view). */
export function storeTypeFor(kind: string | undefined, view: string | undefined): string | undefined {
    const cr = parseCRView(view);
    if (cr) return `crd:${cr.group}/${cr.version}/${cr.plural}`;
    return kind ? PLACES[kind]?.storeType : undefined;
}

/** The key the details panels of this kind use for their remembered sub-tab (UIContext detail tabs). */
export function detailTabKey(kind: string | undefined, view: string | undefined): string | undefined {
    if (parseCRView(view)) return 'customresource';
    return kind ? kind.toLowerCase() : undefined;
}

/** Tab action labels (BottomTab.actionLabel) to squirt actions. No label means details. */
export function actionFromLabel(label: string | undefined): SquirtAction | undefined {
    switch (label) {
        case undefined: case '': return 'details';
        case 'Edit': return 'edit';
        case 'Deps': return 'deps';
        case 'Logs': return 'logs';
        case 'Shell': return 'shell';
        case 'Files': return 'files';
        default: return undefined;
    }
}

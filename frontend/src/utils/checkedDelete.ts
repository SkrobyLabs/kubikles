import { DeleteObjectWithUID } from 'wailsjs/go/main/App';

/**
 * Identity-checked deletes.
 *
 * A list row names an object by name, but a name can be reused (a StatefulSet
 * pod that is deleted and recreated keeps its name and gets a new uid). When
 * the caller knows the uid of the object it selected, the delete goes through
 * a backend call that sends the uid as a precondition, so the API server
 * rejects the call for a different object. Without a uid the legacy by-name
 * call is used unchanged.
 */

/** Marker the backend puts in the error for a uid precondition failure. */
export const REPLACED_MARKER = 'was replaced since it was selected';

/**
 * Kubernetes Kind per resource type string. Both the plural list ids used by
 * the bulk action hook and the singular types used by useBaseResourceActions
 * are listed. A type that is missing here silently falls back to the by-name
 * delete.
 */
export const KIND_BY_RESOURCE_TYPE: Record<string, string> = {
    pod: 'Pod', pods: 'Pod',
    replicaset: 'ReplicaSet', replicasets: 'ReplicaSet',
    deployment: 'Deployment', deployments: 'Deployment',
    statefulset: 'StatefulSet', statefulsets: 'StatefulSet',
    daemonset: 'DaemonSet', daemonsets: 'DaemonSet',
    job: 'Job', jobs: 'Job',
    cronjob: 'CronJob', cronjobs: 'CronJob',
    service: 'Service', services: 'Service',
    ingress: 'Ingress', ingresses: 'Ingress',
    ingressclass: 'IngressClass', ingressclasses: 'IngressClass',
    networkpolicy: 'NetworkPolicy', networkpolicies: 'NetworkPolicy',
    hpa: 'HorizontalPodAutoscaler', hpas: 'HorizontalPodAutoscaler',
    pdb: 'PodDisruptionBudget', pdbs: 'PodDisruptionBudget',
    resourcequota: 'ResourceQuota', resourcequotas: 'ResourceQuota',
    limitrange: 'LimitRange', limitranges: 'LimitRange',
    endpoints: 'Endpoints',
    endpointslice: 'EndpointSlice', endpointslices: 'EndpointSlice',
    role: 'Role', roles: 'Role',
    clusterrole: 'ClusterRole', clusterroles: 'ClusterRole',
    rolebinding: 'RoleBinding', rolebindings: 'RoleBinding',
    clusterrolebinding: 'ClusterRoleBinding', clusterrolebindings: 'ClusterRoleBinding',
    serviceaccount: 'ServiceAccount', serviceaccounts: 'ServiceAccount',
    csidriver: 'CSIDriver', csidrivers: 'CSIDriver',
    csinode: 'CSINode', csinodes: 'CSINode',
    priorityclass: 'PriorityClass', priorityclasses: 'PriorityClass',
    lease: 'Lease', leases: 'Lease',
    event: 'Event', events: 'Event',
    pvc: 'PersistentVolumeClaim', pvcs: 'PersistentVolumeClaim', persistentvolumeclaim: 'PersistentVolumeClaim', persistentvolumeclaims: 'PersistentVolumeClaim',
    pv: 'PersistentVolume', pvs: 'PersistentVolume', persistentvolume: 'PersistentVolume', persistentvolumes: 'PersistentVolume',
    storageclass: 'StorageClass', storageclasses: 'StorageClass',
    namespace: 'Namespace', namespaces: 'Namespace',
    node: 'Node', nodes: 'Node',
    validatingwebhookconfiguration: 'ValidatingWebhookConfiguration', validatingwebhookconfigurations: 'ValidatingWebhookConfiguration',
    mutatingwebhookconfiguration: 'MutatingWebhookConfiguration', mutatingwebhookconfigurations: 'MutatingWebhookConfiguration',
    configmap: 'ConfigMap', configmaps: 'ConfigMap',
    secret: 'Secret', secrets: 'Secret',
};

/** True when err is the backend's "replaced since it was selected" rejection. */
export function isReplacedError(err: unknown): boolean {
    const message = err instanceof Error ? err.message : String(err ?? '');
    return message.includes(REPLACED_MARKER);
}

/**
 * The uid of an object (or identity item) when it can serve as a precondition:
 * non-empty and not a synthetic "namespace/name" key.
 */
export function selectedUid(item: any): string {
    const uid = item?.metadata?.uid;
    return typeof uid === 'string' && uid !== '' && !uid.includes('/') ? uid : '';
}

/**
 * Deletes one object. With a uid and a known kind the identity-checked backend
 * call is used; otherwise legacy() runs (the by-name binding).
 */
export function deleteChecked(
    resourceType: string,
    namespace: string,
    name: string,
    uid: string,
    legacy: () => Promise<void>,
): Promise<void> {
    const kind = KIND_BY_RESOURCE_TYPE[resourceType.toLowerCase()];
    if (uid && kind) {
        return DeleteObjectWithUID(kind, namespace, name, uid);
    }
    return legacy();
}

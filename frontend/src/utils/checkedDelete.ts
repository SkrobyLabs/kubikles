import { DeleteObjectWithUID } from 'wailsjs/go/main/App';
import { BUILTIN_KINDS } from '../lib/links/kinds';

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

/** Kinds that have their own identity-checked call (DeleteCRDWithUID), not DeleteObjectWithUID. */
const OWN_DELETE_CALL = new Set(['CustomResourceDefinition']);

/** Short resource types that some actions hooks use. */
const SHORT_TYPES: Record<string, string> = {
    pvc: 'PersistentVolumeClaim',
    pv: 'PersistentVolume',
    hpa: 'HorizontalPodAutoscaler',
    pdb: 'PodDisruptionBudget',
};

/**
 * Kubernetes Kind per resource type string, built from the kind table of Kubikles links
 * (lib/links/kinds.ts). Each kind has its singular type (the lower-case Kind, used by
 * useBaseResourceActions), its list view id and its store type (the plural ids used by the bulk
 * action hook). A type that is missing here falls back to the by-name delete.
 */
export const KIND_BY_RESOURCE_TYPE: Readonly<Record<string, string>> = (() => {
    const table: Record<string, string> = Object.create(null);
    for (const place of BUILTIN_KINDS) {
        if (OWN_DELETE_CALL.has(place.kind)) continue;
        table[place.kind.toLowerCase()] = place.kind;
        table[place.view] = place.kind;
        table[place.storeType] = place.kind;
    }
    for (const [type, kind] of Object.entries(SHORT_TYPES)) table[type] = kind;
    return Object.freeze(table);
})();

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

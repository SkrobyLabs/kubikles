import type { CompanionRoute } from './navigation'
import type { ResourceIdentity, ResourceKind } from './types'

export type Reference = { apiVersion?: string; kind: string; name: string; namespace?: string; uid?: string }
export type DetailPosition = {
  uid: string
  field: string
  scroll: number
  top?: number
  disclosures: Map<string, boolean>
}

// History only holds a random pointer. Field names, open sections and positions
// are scoped to this browsing session and never include the resource body.
export class DetailTrail {
  private positions = new Map<string, DetailPosition>()

  remember(uid: string, field: string) {
    const key = crypto.randomUUID()
    const controls = document.querySelectorAll<HTMLDetailsElement>('.companion-details details[data-disclosure]')
    const disclosures = new Map(Array.from(controls, control => [control.dataset.disclosure!, control.open]))
    const top = findField(field)?.getBoundingClientRect().top
    this.positions.set(key, { uid, field, scroll: window.scrollY, top, disclosures })
    if (this.positions.size > 30) this.positions.delete(this.positions.keys().next().value!)
    window.history.replaceState({ ...window.history.state, detailPosition: key }, '')
  }

  restore(uid?: string) {
    const position = this.positions.get(window.history.state?.detailPosition)
    return uid && position?.uid === uid ? position : undefined
  }

  clear() { this.positions.clear() }
}

function findField(field: string) {
  return Array.from(document.querySelectorAll<HTMLElement>('.companion-details [data-field]'))
    .find(element => element.dataset.field === field)
}

export function restoreField(position: DetailPosition) {
  const field = findField(position.field)
  if (!field || position.top === undefined) {
    window.scrollTo(0, position.scroll)
    return
  }
  field.focus({ preventScroll: true })
  const bar = document.querySelector('.companion-header')?.getBoundingClientRect().bottom ?? 0
  const desired = Math.max(bar, Math.min(position.top, window.innerHeight - 140))
  window.scrollBy(0, field.getBoundingClientRect().top - desired)
}

const addressable = (name: string) => !!name && name.length <= 1024 && !/[\\/\u0000-\u001f\u007f]/.test(name) && name !== '.' && name !== '..'

// Resolve the recorded kind and served version, without guessing from the name.
// A Pod may only have a node name. The app pins its UID after the first read.
export function resolveReference(from: ResourceIdentity, kinds: ResourceKind[], ref: Reference): CompanionRoute | undefined {
  if (!addressable(ref.name) || (ref.uid !== undefined && !addressable(ref.uid))) return
  const matches = kinds.filter(kind => kind.kind === ref.kind &&
    (!ref.apiVersion || ref.apiVersion === (kind.group ? kind.group + '/' : '') + kind.version))
  if (matches.length !== 1) return
  const { group, version, resource, namespaced } = matches[0]
  const namespace = namespaced ? (ref.namespace ?? from.namespace) : ''
  if ((namespaced && !addressable(namespace)) || (!namespaced && ref.namespace)) return
  if (group === from.group && resource === from.resource && namespace === from.namespace && ref.name === from.name) return
  return { view: 'detail', context: from.context, group, version, resource, namespace, name: ref.name, uid: ref.uid }
}

export function fieldReferences(from: ResourceIdentity, section: string, value: unknown) {
  const refs: { field: string; ref: Reference }[] = []
  // Read only known reference fields and typed ObjectReferences, never labels,
  // annotations or arbitrary strings that happen to match an object name.
  let remaining = 800
  const walk = (entry: unknown, field: string, depth: number) => {
    if (entry === null || typeof entry !== 'object' || depth > 10 || remaining-- <= 0) return
    const source = entry as Record<string, unknown>
    const { apiVersion, kind, name, uid, namespace } = source
    if (typeof apiVersion === 'string' && apiVersion && typeof kind === 'string' && typeof name === 'string'
      && (typeof uid === 'string' && uid || (from.group === 'autoscaling' && from.resource === 'horizontalpodautoscalers' && field === 'spec.scaleTargetRef'))
      && (namespace == null || typeof namespace === 'string')) {
      refs.push({ field, ref: { apiVersion, kind, name, namespace: typeof namespace === 'string' ? namespace : undefined, uid: typeof uid === 'string' ? uid : undefined } })
    }
    if (depth === 0 && field === 'spec' && !from.group) {
      if (from.resource === 'persistentvolumeclaims' && typeof source.volumeName === 'string') {
        refs.push({ field: 'spec.volumeName', ref: { apiVersion: 'v1', kind: 'PersistentVolume', name: source.volumeName } })
      }
      if (['persistentvolumeclaims', 'persistentvolumes'].includes(from.resource) && typeof source.storageClassName === 'string') {
        refs.push({ field: 'spec.storageClassName', ref: { apiVersion: 'storage.k8s.io/v1', kind: 'StorageClass', name: source.storageClassName } })
      }
      if (from.resource === 'pods' && typeof source.serviceAccountName === 'string') {
        refs.push({ field: 'spec.serviceAccountName', ref: { apiVersion: 'v1', kind: 'ServiceAccount', name: source.serviceAccountName } })
      }
    }
    for (const key of Object.keys(source)) {
      if (remaining <= 0 || refs.length >= 24) break
      walk(source[key], Array.isArray(entry) ? field + '[' + key + ']' : field + '.' + key, depth + 1)
    }
  }
  if (section === 'Specification' || section === 'Status') walk(value, section === 'Specification' ? 'spec' : 'status', 0)
  return refs
}

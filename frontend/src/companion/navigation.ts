import type { ResourceIdentity, ResourceKind } from './types'

export type CompanionRoute = {
  view: 'list' | 'detail' | 'logs'
  context: string
  group: string
  version: string
  resource: string
  namespace: string
  name?: string
  uid?: string
}

export type ListPosition = { scroll: number; anchor?: { uid: string; top: number } }
export type ListMemory = ListPosition & {
  search: string
  problems?: boolean
  positions?: Partial<Record<'all' | 'issues', ListPosition>>
}
export type HistoryMemory = { route: CompanionRoute; list?: ListMemory }
export type HistoryPort = Pick<History, 'back' | 'pushState' | 'replaceState'>

const limit = 1024
const safe = (value: string | null, required = false) => {
  if (value === null) return required ? null : ''
  return value.length <= limit && !/[\\/\u0000-\u001f\u007f]/.test(value) ? value : null
}

export function routeFromIdentity(identity: ResourceIdentity, view: 'detail' | 'logs' = 'detail'): CompanionRoute {
  return { view, context: identity.context, group: identity.group, version: identity.version, resource: identity.resource, namespace: identity.namespace, name: identity.name, uid: identity.uid }
}

export function parseRoute(search: string, kinds: ResourceKind[] = []): CompanionRoute | null {
  const q = new URLSearchParams(search)
  const view = q.get('view') || 'list'
  if (view !== 'list' && view !== 'detail' && view !== 'logs') return null
  const context = q.get('context') || ''
  const route: CompanionRoute = {
    view,
    context: context.length <= limit && !/[\u0000-\u001f\u007f]/.test(context) ? context : '',
    group: safe(q.get('group')) ?? '',
    version: safe(q.get('version'), true) || '',
    resource: safe(q.get('resource'), true) || '',
    namespace: safe(q.get('namespace')) ?? '',
    name: safe(q.get('name')) || undefined,
    uid: safe(q.get('uid')) || undefined,
  }
  if (!route.context || !route.version || !route.resource || ((route.view === 'detail' || route.view === 'logs') && !route.name)) return null
  if (kinds.length && !kinds.some(k => k.group === route.group && k.version === route.version && k.resource === route.resource)) return null
  return route
}

export function routeURL(route: CompanionRoute): string {
  const q = new URLSearchParams({ view: route.view, context: route.context, group: route.group, version: route.version, resource: route.resource, namespace: route.namespace })
  if (route.name) q.set('name', route.name)
  if (route.uid) q.set('uid', route.uid)
  return `/companion/?${q.toString()}`
}

export function listFallback(route: CompanionRoute): CompanionRoute {
  return { view: 'list', context: route.context, group: route.group, version: route.version, resource: route.resource, namespace: route.namespace }
}

export function clampRestoredScroll(scroll: number, maximum: number): number {
  return Math.min(Math.max(0, maximum), Math.max(0, scroll))
}

/** Keeps resource scope in browser history without putting session material there. */
export class CompanionHistory {
  constructor(private readonly history: HistoryPort) {}

  openDetail(route: CompanionRoute, list: CompanionRoute, memory: ListMemory) {
    this.history.replaceState({ route: list, list: memory } satisfies HistoryMemory, '', routeURL(list))
    this.history.pushState({ route } satisfies HistoryMemory, '', routeURL(route))
  }

  screenBack(fallback: CompanionRoute) {
    this.history.back()
    return fallback
  }

  restore(value: unknown): HistoryMemory | undefined {
    if (!value || typeof value !== 'object') return undefined
    const memory = value as Partial<HistoryMemory>
    if (!memory.route || typeof memory.route !== 'object') return undefined
    return memory as HistoryMemory
  }
}

/** Scope passed to future log/action owners. It is invalidated with every view change. */
export type ViewScope = { sessionGeneration: number; viewGeneration: number; identity: Readonly<ResourceIdentity>; signal: AbortSignal; isCurrent: () => boolean }

export class ScopeManager {
  private generation = 0
  private controller?: AbortController

  replace(sessionGeneration: number, identity: ResourceIdentity): ViewScope {
    this.controller?.abort()
    const controller = new AbortController()
    this.controller = controller
    const viewGeneration = ++this.generation
    return { sessionGeneration, viewGeneration, identity, signal: controller.signal, isCurrent: () => !controller.signal.aborted && viewGeneration === this.generation }
  }

  invalidate() { this.controller?.abort(); this.controller = undefined; this.generation++ }
}

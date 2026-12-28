import { CompanionAPI, CompanionAPIError } from './api'
import type { CompanionRoute } from './navigation'
import type { ResourceDetail, ResourceEvents, ResourceKind, ResourceSummary } from './types'

export type ReadPhase = 'idle' | 'loading' | 'refreshing' | 'complete' | 'error' | 'incomplete'
export type ContextItem = { name: string }
export type NamespaceItem = { name: string }
export type ReadState = {
  phase: ReadPhase
  contexts: string[]
  kinds: ResourceKind[]
  namespaces: string[]
  warnings: string[]
  discovering?: boolean
  discoveryFailed?: boolean
  context: string
  namespace: string
  kind?: ResourceKind
  items: ResourceSummary[]
  updates?: ResourceSummary[]
  search: string
  complete: boolean
  stale?: boolean
  listUpdatedAt?: number
  error?: CompanionAPIError
  detail?: ResourceDetail
  events?: ResourceEvents
}

type Page = { items: ResourceSummary[]; continue?: string }
type Kinds = { kinds: ResourceKind[]; warnings?: (string | { Message?: string; message?: string })[] }
const pods: ResourceKind = { group: '', version: 'v1', resource: 'pods', kind: 'Pod', label: 'Pods', namespaced: true }
const emptyState = (): ReadState => ({
  phase: 'idle', contexts: [], kinds: [], namespaces: [], warnings: [],
  context: '', namespace: '', items: [], search: '', complete: false,
})
const matches = (kind: ResourceKind, route: CompanionRoute | ResourceKind) =>
  kind.group === route.group && kind.version === route.version && kind.resource === route.resource
const searchKeys = new WeakMap<ResourceSummary, string>()
export function filterResources(items: ResourceSummary[], search: string) {
  const term = search.trim().toLocaleLowerCase()
  if (!term) return items
  return items.filter(item => {
    let key = searchKeys.get(item)
    if (key === undefined) { key = item.identity.name.toLocaleLowerCase(); searchKeys.set(item, key) }
    return key.includes(term)
  })
}

const identityKey = (item: ResourceSummary) => {
  const i = item.identity
  return [i.context, i.group, i.version, i.resource, i.namespace, i.name, i.uid].join('\u0000')
}

/** Session-local resource reader. It never changes the desktop context. */
export class ReadController {
  private readonly api: CompanionAPI
  private state = emptyState()
  // Opening a detail changes the active namespace and possibly the kind.
  // Keep the scope of the one retained list independent of those changes.
  private listScope?: { context: string; kind: ResourceKind; namespace: string }
  private readonly selectedNamespaces = new Map<string, string>()
  private listeners = new Set<(state: ReadState) => void>()
  private work?: AbortController
  private discovery?: AbortController
  private discoveryInterrupted = false
  private generation = 0
  private refreshTimer?: ReturnType<typeof setInterval>
  private detailPoll?: AbortController
  private detailRefreshTimer?: ReturnType<typeof setInterval>

  constructor(api: CompanionAPI) { this.api = api }
  subscribe(listener: (state: ReadState) => void) { this.listeners.add(listener); listener(this.state); return () => this.listeners.delete(listener) }
  snapshot() { return this.state }
  private publish(next: Partial<ReadState>) { this.state = { ...this.state, ...next }; this.listeners.forEach(listener => listener(this.state)) }

  async initialize(initialContext: string, route?: CompanionRoute) {
    const generation = ++this.generation
    this.cancel()
    this.listScope = undefined
    this.state = emptyState()
    this.publish({ phase: 'loading' })
    const abort = new AbortController()
    this.work = abort
    try {
      const result = await this.api.request<{ contexts: ContextItem[]; initialContext: string }>('GET', '/companion/api/v1/contexts', { signal: abort.signal })
      if (generation !== this.generation || abort.signal.aborted) return
      const contexts = result.contexts.map(item => item.name)
      const preferred = route?.context || initialContext || result.initialContext
      const context = contexts.includes(preferred) ? preferred : ''
      this.publish({ contexts, context, phase: context ? 'idle' : 'complete', warnings: context ? [] : [initialContext ? 'The paired context is not available. Select a context to continue.' : 'Select a context to begin browsing.'] })
      if (context) await this.selectContext(context, route)
      else if (route) this.fail(new CompanionAPIError(0, { code: 'context_not_found', message: 'This context is unavailable. Select a context to continue.' }))
    } catch (error) { if (generation === this.generation && !abort.signal.aborted) this.fail(error) }
    finally { if (this.work === abort) this.work = undefined }
  }

  async selectContext(context: string, route?: CompanionRoute, search = '') {
    ++this.generation
    this.cancel()
    this.discoveryInterrupted = false
    this.listScope = undefined
    // /resources and /resource independently validate the requested kind on the
    // server. A known context can open core Pods without waiting for CRD discovery.
    const immediate = this.state.contexts.includes(context) && (!route || matches(pods, route))
    const namespace = route?.namespace ?? this.selectedNamespaces.get(context) ?? ''
    this.publish({ context, namespace, kind: immediate ? pods : undefined,
      namespaces: [], kinds: immediate ? [pods] : [], items: [], updates: undefined, search, detail: undefined, events: undefined,
      complete: false, stale: false, phase: 'loading', error: undefined, warnings: [], discovering: !!context, discoveryFailed: false })
    if (!context) { this.publish({ phase: 'idle', warnings: ['Select a context to begin browsing.'] }); return }
    const initial = immediate ? this.openSelection(pods, route) : undefined
    await Promise.all([initial, this.discover(!immediate, route)])
  }

  private openSelection(kind: ResourceKind, route?: CompanionRoute) {
    const namespace = kind.namespaced ? route?.namespace ?? this.state.namespace : ''
    if (route?.view === 'list' && kind.namespaced) this.selectedNamespaces.set(route.context, namespace)
    this.publish({ kind, namespace })
    return route?.name && route.view !== 'list' ? this.loadDetail(route.name, route.uid) : this.loadList(kind, namespace)
  }

  // Discovery belongs to the context, not a particular list, detail or poll.
  // Either auxiliary request can finish after the user opens a pod.
  private async discover(open: boolean, route?: CompanionRoute) {
    this.discovery?.abort()
    this.discoveryInterrupted = false
    const abort = new AbortController()
    this.discovery = abort
    const { context } = this.state
    const options = { query: { context }, signal: abort.signal }
    const catalog = this.api.request<Kinds>('GET', '/companion/api/v1/kinds', options).then(result => {
      if (abort.signal.aborted) return
      const kinds = [...result.kinds].sort((a, b) => a.label.localeCompare(b.label))
      const warnings = (result.warnings || []).map(w => typeof w === 'string' ? w : w.message || w.Message || 'Some resource types are unavailable.')
      const preferred = kinds.find(kind => matches(kind, route || pods))
      if (!preferred && !route) warnings.push(kinds.length ? 'Pods are unavailable. Select a resource kind to begin browsing.' : 'No supported resource kinds were discovered for this context. Refresh to retry.')
      this.publish({ kinds, warnings: [...this.state.warnings, ...warnings], discovering: false })
      if (open) {
        if (preferred) return this.openSelection(preferred, route)
        if (route) this.unavailableKind()
        else this.publish({ phase: 'idle' })
      }
    }, error => {
      if (abort.signal.aborted) return
      this.publish({ discovering: false, discoveryFailed: true })
      if (open) this.fail(error)
      else this.publish({ warnings: [...this.state.warnings, 'Resource discovery failed. Refresh to retry.'] })
    })
    const namespaces = this.api.request<{ namespaces: NamespaceItem[] }>('GET', '/companion/api/v1/namespaces', options).then(result => {
      if (!abort.signal.aborted) this.publish({ namespaces: result.namespaces.map(item => item.name) })
    }, () => {
      if (!abort.signal.aborted) this.publish({ discoveryFailed: true, warnings: [...this.state.warnings, 'Namespaces could not be listed. You can use All namespaces or enter a namespace.'] })
    })
    await Promise.all([catalog, namespaces])
    if (this.discovery === abort) this.discovery = undefined
  }

  private resumeDiscovery() {
    if (!this.discovery && (this.discoveryInterrupted || this.state.discoveryFailed)) {
      this.publish({ discoveryFailed: false, discovering: true, warnings: [] })
      void this.discover(false)
    }
  }

  async refresh() {
    if (!this.state.contexts.length && !this.state.context) return this.initialize('')
    if (!this.state.kind) return this.selectContext(this.state.context)
    this.resumeDiscovery()
    return this.loadList()
  }

  preferredNamespace(context: string) {
    return context === this.state.context && this.state.kind?.namespaced
      ? this.state.namespace : this.selectedNamespaces.get(context) ?? ''
  }
  async selectScope(context: string, namespace: string) {
    if (!this.state.contexts.includes(context)) return
    if (context === this.state.context && this.state.kind?.namespaced) {
      if (namespace !== this.state.namespace) await this.selectNamespace(namespace)
      return
    }
    this.selectedNamespaces.set(context, namespace)
    await this.selectContext(context)
  }
  // Only surface counts from a complete, successful read of this exact scope.
  // Discovery itself shouldn't enumerate objects of every kind.
  loadedCount(kind: ResourceKind) {
    const scope = this.listScope
    if (!scope || !this.state.complete || this.state.stale || this.state.error ||
        scope.context !== this.state.context || !matches(scope.kind, kind) ||
        scope.namespace !== (kind.namespaced ? this.preferredNamespace(scope.context) : '')) return
    return (this.state.updates ?? this.state.items).length
  }
  async selectKind(kind: ResourceKind) {
    const namespace = kind.namespaced ? this.preferredNamespace(this.state.context) : ''
    this.publish({ kind, namespace, items: [], updates: undefined, search: '', detail: undefined, events: undefined, complete: false })
    await this.loadList(kind, namespace)
  }
  async selectNamespace(namespace: string) {
    if (!this.state.kind?.namespaced) return
    this.selectedNamespaces.set(this.state.context, namespace)
    this.publish({ namespace, items: [], updates: undefined, search: '', detail: undefined, events: undefined, complete: false })
    await this.loadList(this.state.kind, namespace)
  }
  showUpdates() {
    if (this.state.updates) this.publish({ items: this.state.updates, updates: undefined })
  }
  setSearch(search: string) { this.showUpdates(); this.publish({ search }) }
  get filteredItems() { return filterResources(this.state.items, this.state.search) }

  private hasList(kind: ResourceKind, namespace: string) {
    return this.state.items.length > 0 && this.state.complete && !!this.listScope &&
      this.listScope.context === this.state.context && matches(this.listScope.kind, kind) && this.listScope.namespace === namespace
  }

  async loadList(kind = this.state.kind, namespace = this.state.namespace, { restarted = false, poll = false } = {}): Promise<void> {
    if (!kind || !this.state.context) return
    const generation = ++this.generation
    this.cancelRead()
    const abort = new AbortController(); this.work = abort
    // Keep a complete list mounted during a same-scope refresh. Publishing
    // empty rows or only the first page would collapse the scroll position.
    const refreshing = this.hasList(kind, namespace)
    this.listScope = { context: this.state.context, kind, namespace }
    this.publish({
      phase: refreshing ? 'refreshing' : 'loading',
      listUpdatedAt: refreshing ? this.state.listUpdatedAt : undefined,
      items: refreshing ? this.state.items : [], complete: refreshing, stale: refreshing && this.state.stale,
      error: undefined, detail: undefined, events: undefined, updates: poll ? this.state.updates : undefined,
    })
    let continuation: string | undefined
    const seen = new Set<string>()
    const values = new Map<string, ResourceSummary>()
    const previous = refreshing ? new Map(this.state.items.map(item => [identityKey(item), item])) : undefined
    try {
      do {
        const page = await this.api.request<Page>('GET', '/companion/api/v1/resources', { query: { context: this.state.context, group: kind.group, version: kind.version, resource: kind.resource, namespace, continue: continuation }, signal: abort.signal })
        if (generation !== this.generation || abort.signal.aborted) return
        for (const item of page.items) {
          const key = identityKey(item)
          const old = previous?.get(key)
          values.set(key, old && old.identity.resourceVersion === item.identity.resourceVersion ? old : item)
        }
        if (page.continue && seen.has(page.continue)) throw new CompanionAPIError(0, { code: 'pagination_loop', message: 'The resource list could not be completed. Refresh to try again.', retryable: true })
        if (page.continue) seen.add(page.continue)
        continuation = page.continue
        if (!refreshing || !continuation) {
          let items = [...values.values()]
          let updates: ResourceSummary[] | undefined
          if (poll && previous) {
            // Keep the order under the reader's finger. Apply status updates
            // and removals now, offer newly arrived identities explicitly.
            const retained: ResourceSummary[] = []
            for (const key of previous.keys()) {
              const current = values.get(key)
              if (current) retained.push(current)
            }
            if (retained.length < items.length) {
              const arrivals = items.filter(item => !previous.has(identityKey(item)))
              if (retained.length && !this.state.search) updates = [...arrivals, ...retained]
              else retained.push(...arrivals)
            }
            items = retained
          }
          const unchanged = items.length === this.state.items.length && items.every((item, i) => item === this.state.items[i])
          this.publish({ listUpdatedAt: continuation ? this.state.listUpdatedAt : Date.now(),
            items: unchanged ? this.state.items : items, updates, stale: false, complete: !continuation, phase: continuation ? 'loading' : 'complete' })
        }
      } while (continuation)
    } catch (error) {
      if (generation !== this.generation || abort.signal.aborted) return
      if (error instanceof CompanionAPIError && error.status === 409 && error.code === 'pagination_expired' && !restarted) {
        return this.loadList(kind, namespace, { restarted: true, poll })
      }
      const failure = this.asError(error)
      const stale = refreshing && failure.retryable && (failure.status === 0 || failure.status === 429 || failure.status >= 500)
      const denied = failure.status === 401 || failure.status === 403
      const items = denied ? [] : stale ? this.state.items : [...values.values()]
      this.publish({ items, updates: undefined, stale, complete: stale, listUpdatedAt: stale ? this.state.listUpdatedAt : undefined,
        phase: stale || !items.length ? 'error' : 'incomplete', error: failure })
    } finally {
      if (generation === this.generation && this.work === abort) this.work = undefined
    }
  }

  async loadDetail(name: string, uid?: string, mode: 'open' | 'poll' | 'refresh' = 'open') {
    const kind = this.state.kind
    if (!kind || !this.state.context) return
    if (mode !== 'poll' && this.discoveryInterrupted) this.resumeDiscovery()
    const generation = ++this.generation
    this.cancelRead()
    const abort = new AbortController(); this.work = abort
    if (mode !== 'open' && uid && this.state.detail?.identity.uid === uid && this.state.detail.identity.name === name) {
      this.detailPoll = abort
    } else {
      this.publish({ phase: 'loading', detail: undefined, events: undefined, error: undefined })
    }
    try {
      const query = { context: this.state.context, group: kind.group, version: kind.version, resource: kind.resource, namespace: kind.namespaced ? this.state.namespace : '', name, uid }
      const options = { query, signal: abort.signal }
      const resource = this.api.request<ResourceDetail>('GET', '/companion/api/v1/resource', options)
      // Pods have no event panel. Other kinds can show verified health
      // immediately, even if event lookup is slow or permission is denied.
      const events = matches(kind, pods) ? undefined
        : this.api.request<ResourceEvents>('GET', '/companion/api/v1/resource-events', options).catch(() => undefined)
      const detail = await resource
      if (generation !== this.generation || abort.signal.aborted) return
      if (uid && detail.identity.uid !== uid) {
        throw new CompanionAPIError(409, { code: 'stale_resource', message: 'The resource identity changed.' })
      }
      const old = this.state.detail
      const same = old && old.identity.uid === detail.identity.uid && old.identity.resourceVersion === detail.identity.resourceVersion
      // Manual refresh renews expired action previews even at the same version.
      this.publish({ phase: 'complete', detail: same && mode === 'poll' ? old : detail, error: undefined, events: same ? this.state.events : undefined })
      if (events) {
        const result = await events
        if (generation === this.generation && !abort.signal.aborted) this.publish({ events: result })
      }
    } catch (error) {
      // A failed check must never leave an actionable stale identity on screen.
      if (generation === this.generation && !abort.signal.aborted) {
        abort.abort()
        this.publish({ phase: 'error', detail: undefined, events: undefined, error: this.asError(error) })
      }
    } finally {
      if (this.work === abort) this.work = undefined
      if (this.detailPoll === abort) this.detailPoll = undefined
    }
  }

  beginDetailNavigation() {
    ++this.generation
    this.cancelRead()
    this.publish({ detail: undefined, events: undefined, phase: 'loading', error: undefined })
  }

  async loadDetailRoute(route: CompanionRoute) {
    if ((route.view !== 'detail' && route.view !== 'logs') || !route.name) return
    if (this.state.context !== route.context || !this.state.kinds.length) return this.selectContext(route.context, route)
    const kind = this.state.kinds.find(value => matches(value, route))
    if (!kind) return this.unavailableKind()
    this.publish({ kind, namespace: kind.namespaced ? route.namespace : '', detail: undefined, events: undefined })
    await this.loadDetail(route.name, route.uid)
  }

  async loadListRoute(route: CompanionRoute, search = '') {
    if (route.view !== 'list' || !route.context) return
    if (this.state.context !== route.context || !this.state.kinds.length) return this.selectContext(route.context, route, search)
    const kind = this.state.kinds.find(value => matches(value, route))
    if (!kind) return this.unavailableKind()
    const namespace = kind.namespaced ? route.namespace : ''
    if (kind.namespaced) this.selectedNamespaces.set(route.context, namespace)
    const reuse = this.hasList(kind, namespace) && !this.state.stale && !this.state.error
    this.publish({ kind, namespace, search, complete: reuse, detail: undefined, events: undefined,
      items: reuse ? this.state.items : [], updates: reuse ? this.state.updates : undefined })
    this.resumeDiscovery()
    await this.loadList(kind, namespace, { poll: reuse })
  }

  startPolling(visible: boolean, activeList: boolean) {
    this.stopPolling()
    if (!visible || !activeList) return
    this.refreshTimer = setInterval(() => { if (!this.work && this.state.phase !== 'loading') void this.loadList(undefined, undefined, { poll: true }) }, 15_000)
  }
  stopPolling() { if (this.refreshTimer !== undefined) clearInterval(this.refreshTimer); this.refreshTimer = undefined }
  startDetailPolling(visible: boolean, activeDetail: boolean) {
    this.stopDetailPolling()
    if (!visible || !activeDetail) return
    this.detailRefreshTimer = setInterval(() => {
      if (!this.work && this.state.detail) void this.loadDetail(this.state.detail.identity.name, this.state.detail.identity.uid, 'poll')
    }, 5_000)
  }
  stopDetailPolling() {
    if (this.detailRefreshTimer !== undefined) clearInterval(this.detailRefreshTimer)
    this.detailRefreshTimer = undefined
    // Entering a confirmation also cancels a poll that is already in flight.
    if (this.detailPoll) {
      this.detailPoll.abort()
      if (this.work === this.detailPoll) this.work = undefined
      this.detailPoll = undefined
    }
  }
  private cancelRead() { this.work?.abort(); this.work = undefined; this.detailPoll = undefined }
  cancel() {
    this.cancelRead()
    if (this.discovery) {
      this.discoveryInterrupted = true
      this.discovery.abort()
      this.discovery = undefined
    }
  }
  clear() {
    ++this.generation
    this.cancel()
    this.stopPolling()
    this.stopDetailPolling()
    this.listScope = undefined
    this.selectedNamespaces.clear()
    this.discoveryInterrupted = false
    this.state = emptyState()
    this.publish({})
  }
  dispose() { this.clear(); this.listeners.clear() }
  private asError(error: unknown) { return error instanceof CompanionAPIError ? error : new CompanionAPIError(0, { code: 'transport_error', message: 'Companion cannot be reached', retryable: true }) }
  private fail(error: unknown) { this.publish({ phase: 'error', error: this.asError(error) }) }
  private unavailableKind() {
    this.fail(new CompanionAPIError(0, { code: 'unsupported_resource', message: 'This resource is not available in the current companion catalog.' }))
  }
}

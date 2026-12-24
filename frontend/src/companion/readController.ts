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
  context: string
  namespace: string
  kind?: ResourceKind
  items: ResourceSummary[]
  search: string
  complete: boolean
  error?: CompanionAPIError
  detail?: ResourceDetail
  events?: ResourceEvents
}

type Page = { items: ResourceSummary[]; continue?: string }
type Kinds = { kinds: ResourceKind[]; warnings?: (string | { Message?: string; message?: string })[] }

const identityKey = (item: ResourceSummary) => {
  const i = item.identity
  return [i.context, i.group, i.version, i.resource, i.namespace, i.name, i.uid].join('\u0000')
}

/** Session-local resource reader. It never changes the desktop context. */
export class ReadController {
  private readonly api: CompanionAPI
  private state: ReadState = { phase: 'idle', contexts: [], kinds: [], namespaces: [], warnings: [], context: '', namespace: '', items: [], search: '', complete: false }
  private listeners = new Set<(state: ReadState) => void>()
  private work?: AbortController
  private generation = 0
  private refreshTimer?: ReturnType<typeof setInterval>
  private detailPoll?: AbortController
  private detailRefreshTimer?: ReturnType<typeof setInterval>

  constructor(api: CompanionAPI) { this.api = api }
  subscribe(listener: (state: ReadState) => void) { this.listeners.add(listener); listener(this.state); return () => this.listeners.delete(listener) }
  snapshot() { return this.state }
  private publish(next: Partial<ReadState>) { this.state = { ...this.state, ...next }; this.listeners.forEach(listener => listener(this.state)) }

  async initialize(initialContext: string) {
    const generation = ++this.generation
    this.cancel()
    this.publish({ phase: 'loading', error: undefined, items: [], complete: false, detail: undefined, events: undefined })
    const abort = new AbortController()
    this.work = abort
    try {
      const result = await this.api.request<{ contexts: ContextItem[]; initialContext: string }>('GET', '/companion/api/v1/contexts', { signal: abort.signal })
      if (generation !== this.generation || abort.signal.aborted) return
      const contexts = result.contexts.map(item => item.name)
      const preferred = initialContext || result.initialContext
      const context = contexts.includes(preferred) ? preferred : ''
      this.publish({ contexts, context, phase: context ? 'idle' : 'complete', warnings: context ? [] : [initialContext ? 'The paired context is not available. Select a context to continue.' : 'Select a context to begin browsing.'] })
      if (context) await this.selectContext(context)
    } catch (error) { if (generation === this.generation && !abort.signal.aborted) this.fail(error) }
    finally { if (this.work === abort) this.work = undefined }
  }

  async selectContext(context: string) {
    const generation = ++this.generation
    this.cancel()
    this.publish({ context, namespace: '', kind: undefined, namespaces: [], kinds: [], items: [], search: '', detail: undefined, events: undefined, complete: false, phase: 'loading', error: undefined, warnings: [] })
    if (!context) { this.publish({ phase: 'idle', warnings: ['Select a context to begin browsing.'] }); return }
    const abort = new AbortController(); this.work = abort
    try {
      const [kindsResult, namespacesResult] = await Promise.allSettled([
        this.api.request<Kinds>('GET', '/companion/api/v1/kinds', { query: { context }, signal: abort.signal }),
        this.api.request<{ namespaces: NamespaceItem[] }>('GET', '/companion/api/v1/namespaces', { query: { context }, signal: abort.signal }),
      ])
      if (generation !== this.generation || abort.signal.aborted) return
      if (kindsResult.status === 'rejected') throw kindsResult.reason
      const kinds = [...kindsResult.value.kinds].sort((a, b) => a.label.localeCompare(b.label))
      const warnings = (kindsResult.value.warnings || []).map(warning => typeof warning === 'string' ? warning : warning.message || warning.Message || 'Some resource types are unavailable.')
      const namespaces = namespacesResult.status === 'fulfilled' ? namespacesResult.value.namespaces.map(item => item.name) : []
      if (namespacesResult.status === 'rejected') warnings.push('Namespaces could not be listed. You can use All namespaces or enter a namespace.')
      const preferred = kinds.find(kind => kind.group === '' && kind.version === 'v1' && kind.resource === 'pods')
      if (!preferred) warnings.push(kinds.length ? 'Pods are unavailable. Select a resource kind to begin browsing.' : 'No supported resource kinds were discovered for this context. Refresh to retry.')
      this.publish({ kinds, namespaces, warnings, kind: preferred, phase: 'idle' })
      if (preferred) await this.loadList(preferred, '')
    } catch (error) { if (generation === this.generation && !abort.signal.aborted) this.fail(error) }
    finally { if (this.work === abort) this.work = undefined }
  }

  async refresh() {
    if (!this.state.contexts.length && !this.state.context) return this.initialize('')
    if (!this.state.kind) return this.selectContext(this.state.context)
    return this.loadList()
  }

  async selectKind(kind: ResourceKind) {
    this.publish({ kind, namespace: kind.namespaced ? this.state.namespace : '', items: [], search: '', detail: undefined, events: undefined, complete: false })
    await this.loadList(kind, kind.namespaced ? this.state.namespace : '')
  }
  async selectNamespace(namespace: string) {
    if (!this.state.kind?.namespaced) return
    this.publish({ namespace, items: [], search: '', detail: undefined, events: undefined, complete: false })
    await this.loadList(this.state.kind, namespace)
  }
  setSearch(search: string) { this.publish({ search }) }
  get filteredItems() { const term = this.state.search.trim().toLocaleLowerCase(); return term ? this.state.items.filter(item => item.identity.name.toLocaleLowerCase().includes(term)) : this.state.items }

  async loadList(kind = this.state.kind, namespace = this.state.namespace, restarted = false): Promise<void> {
    if (!kind || !this.state.context) return
    const generation = ++this.generation
    this.cancel()
    const abort = new AbortController(); this.work = abort
    // Keep a complete list mounted during a same-scope refresh. Publishing
    // empty rows or only the first page would collapse the scroll position.
    const refreshing = this.state.items.length > 0 && this.state.complete && this.state.kind === kind && this.state.namespace === namespace
    this.publish({
      phase: refreshing ? 'refreshing' : 'loading',
      items: refreshing ? this.state.items : [], complete: refreshing,
      error: undefined, detail: undefined, events: undefined,
    })
    let continuation: string | undefined
    const seen = new Set<string>()
    const values = new Map<string, ResourceSummary>()
    try {
      do {
        const page = await this.api.request<Page>('GET', '/companion/api/v1/resources', { query: { context: this.state.context, group: kind.group, version: kind.version, resource: kind.resource, namespace, continue: continuation }, signal: abort.signal })
        if (generation !== this.generation || abort.signal.aborted) return
        page.items.forEach(item => values.set(identityKey(item), item))
        if (page.continue && seen.has(page.continue)) throw new CompanionAPIError(0, { code: 'pagination_loop', message: 'The resource list could not be completed. Refresh to try again.', retryable: true })
        if (page.continue) seen.add(page.continue)
        continuation = page.continue
        if (!refreshing || !continuation) this.publish({ items: [...values.values()], complete: !continuation, phase: continuation ? 'loading' : 'complete' })
      } while (continuation)
    } catch (error) {
      if (generation !== this.generation || abort.signal.aborted) return
      if (error instanceof CompanionAPIError && error.status === 409 && error.code === 'pagination_expired' && !restarted) {
        return this.loadList(kind, namespace, true)
      }
      this.publish({ items: [...values.values()], complete: false, phase: values.size ? 'incomplete' : 'error', error: this.asError(error) })
    } finally {
      if (generation === this.generation && this.work === abort) this.work = undefined
    }
  }

  async loadDetail(name: string, uid?: string, background = false) {
    const kind = this.state.kind
    if (!kind || !this.state.context) return
    const generation = ++this.generation
    this.cancel()
    const abort = new AbortController(); this.work = abort
    if (background && uid && this.state.detail?.identity.uid === uid && this.state.detail.identity.name === name) {
      this.detailPoll = abort
    } else {
      this.publish({ phase: 'loading', detail: undefined, events: undefined, error: undefined })
    }
    try {
      const query = { context: this.state.context, group: kind.group, version: kind.version, resource: kind.resource, namespace: kind.namespaced ? this.state.namespace : '', name, uid }
      const [detailResult, eventsResult] = await Promise.allSettled([
        this.api.request<ResourceDetail>('GET', '/companion/api/v1/resource', { query, signal: abort.signal }),
        this.api.request<ResourceEvents>('GET', '/companion/api/v1/resource-events', { query, signal: abort.signal }),
      ])
      if (detailResult.status === 'rejected') throw detailResult.reason
      if (generation === this.generation && !abort.signal.aborted) this.publish({ phase: 'complete', detail: detailResult.value, events: eventsResult.status === 'fulfilled' ? eventsResult.value : undefined })
    } catch (error) {
      // A failed check must never leave an actionable stale identity on screen.
      if (generation === this.generation && !abort.signal.aborted) this.publish({ phase: 'error', detail: undefined, events: undefined, error: this.asError(error) })
    } finally {
      if (this.work === abort) this.work = undefined
      if (this.detailPoll === abort) this.detailPoll = undefined
    }
  }

  async loadDetailRoute(route: CompanionRoute) {
    if ((route.view !== 'detail' && route.view !== 'logs') || !route.name) return
    if (this.state.context !== route.context || !this.state.kinds.length) await this.selectContext(route.context)
    const kind = this.state.kinds.find(value => value.group === route.group && value.version === route.version && value.resource === route.resource)
    if (!kind) {
      this.fail(new CompanionAPIError(0, { code: 'unsupported_resource', message: 'This resource is not available in the current companion catalog.' }))
      return
    }
    this.publish({ kind, namespace: kind.namespaced ? route.namespace : '', detail: undefined, events: undefined })
    await this.loadDetail(route.name, route.uid)
  }

  async loadListRoute(route: CompanionRoute, search = '') {
    if (route.view !== 'list' || !route.context) return
    if (this.state.context !== route.context || !this.state.kinds.length) await this.selectContext(route.context)
    const kind = this.state.kinds.find(value => value.group === route.group && value.version === route.version && value.resource === route.resource)
    if (!kind) {
      this.fail(new CompanionAPIError(0, { code: 'unsupported_resource', message: 'This resource is not available in the current companion catalog.' }))
      return
    }
    const namespace = kind.namespaced ? route.namespace : ''
    this.publish({ kind, namespace, items: [], search, complete: false, detail: undefined, events: undefined })
    await this.loadList(kind, namespace)
  }

  startPolling(visible: boolean, activeList: boolean) {
    this.stopPolling()
    if (!visible || !activeList) return
    this.refreshTimer = setInterval(() => { if (!this.work && this.state.phase !== 'loading') void this.loadList() }, 15_000)
  }
  stopPolling() { if (this.refreshTimer !== undefined) clearInterval(this.refreshTimer); this.refreshTimer = undefined }
  startDetailPolling(visible: boolean, activeDetail: boolean) {
    this.stopDetailPolling()
    if (!visible || !activeDetail) return
    this.detailRefreshTimer = setInterval(() => {
      if (!this.work && this.state.detail) void this.loadDetail(this.state.detail.identity.name, this.state.detail.identity.uid, true)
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
  cancel() { this.work?.abort(); this.work = undefined; this.detailPoll = undefined }
  clear() { ++this.generation; this.cancel(); this.stopPolling(); this.stopDetailPolling(); this.publish({ phase: 'idle', contexts: [], kinds: [], namespaces: [], warnings: [], context: '', namespace: '', kind: undefined, items: [], search: '', complete: false, detail: undefined, events: undefined, error: undefined }) }
  dispose() { this.clear(); this.listeners.clear() }
  private asError(error: unknown) { return error instanceof CompanionAPIError ? error : new CompanionAPIError(0, { code: 'transport_error', message: 'Companion cannot be reached', retryable: true }) }
  private fail(error: unknown) { this.publish({ phase: 'error', error: this.asError(error) }) }
}

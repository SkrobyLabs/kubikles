import { CompanionAPI, CompanionAPIError } from './api'
import type { EvictionPreview, ResourceIdentity } from './types'
import type { ViewScope } from './navigation'

export type ActionPhase = 'loading' | 'unavailable' | 'ready' | 'confirming' | 'submitting' | 'terminal' | 'idle'
export type ActionState = { phase: ActionPhase; preview?: EvictionPreview; message?: string }
export type ActionPorts = { now?: () => number; requestID?: () => string; onRefresh?: () => void; onTerminal?: (message: string) => void; onUncertain?: () => void }

const sameIdentity = (a: ResourceIdentity, b: ResourceIdentity) => a.context === b.context && a.group === b.group && a.version === b.version && a.resource === b.resource && a.namespace === b.namespace && a.name === b.name && a.uid === b.uid && a.resourceVersion === b.resourceVersion

/** Owns one deliberate pod action. It never retries or retains a token after it settles. */
export class ActionController {
  private state: ActionState = { phase: 'idle' }
  private listeners = new Set<(state: ActionState) => void>()
  private operation = 0
  private abort?: AbortController
  private scope?: ViewScope
  private readonly now: () => number
  private readonly requestID: () => string

  constructor(private readonly api: CompanionAPI, private readonly ports: ActionPorts = {}) {
    this.now = ports.now || Date.now
    this.requestID = ports.requestID || (() => crypto.randomUUID())
  }
  subscribe(listener: (state: ActionState) => void) { this.listeners.add(listener); listener(this.state); return () => { this.listeners.delete(listener) } }
  snapshot() { return this.state }
  open(scope: ViewScope) {
    this.cancelRequest(); this.scope = scope; this.replace({ phase: 'loading', preview: undefined, message: undefined }); const operation = this.begin()
    void this.load(operation)
  }
  ask() {
    if (this.state.phase !== 'ready' || !this.scope?.isCurrent()) return
    if (this.validPreview()) this.replace({ phase: 'confirming' })
    else this.replace({ phase: 'unavailable', preview: undefined, message: 'This confirmation expired. Refresh details to get a new preview.' })
  }
  cancel() {
    if (this.state.phase !== 'confirming') return
    this.cancelRequest()
    this.replace({ phase: 'ready', message: undefined })
  }
  async confirm() {
    const preview = this.state.preview
    if (this.state.phase !== 'confirming' || !preview) return
    if (!this.validPreview()) {
      this.replace({ phase: 'unavailable', preview: undefined, message: 'This confirmation expired. Refresh details to get a new preview.' })
      return
    }
    const operation = this.begin(); const requestId = this.requestID(); this.replace({ phase: 'submitting' })
    try {
      await this.api.request('POST', '/companion/api/v1/pods/evictions', { body: { previewToken: preview.previewToken, requestId }, signal: this.abort!.signal })
      this.finish(operation, 'Eviction request accepted. Refreshing this pod does not confirm termination.')
    } catch (error) {
      if (!this.current(operation) || (error instanceof DOMException && error.name === 'AbortError')) return
      const message = actionMessage(error)
      if (!(error instanceof CompanionAPIError) || error.code === 'eviction_outcome_unknown' || error.status === 0) {
        this.abort = undefined
        this.replace({ phase: 'terminal', preview: undefined, message })
        this.ports.onUncertain?.()
        this.ports.onRefresh?.()
        return
      }
      this.finish(operation, message)
    }
  }
  close() { this.cancelRequest(); this.scope = undefined; this.replace({ phase: 'idle', preview: undefined, message: undefined }) }
  private async load(operation: number) {
    const identity = this.scope!.identity
    try {
      const preview = await this.api.request<EvictionPreview>('GET', '/companion/api/v1/pods/eviction-preview', { query: { context: identity.context, namespace: identity.namespace, name: identity.name, uid: identity.uid }, signal: this.abort!.signal })
      if (!this.current(operation)) return
      if (!sameIdentity(preview.identity, identity)) { this.replace({ phase: 'unavailable', message: 'This pod changed. Refresh it before requesting an action.' }); return }
      if (!preview.allowed) { this.replace({ phase: 'unavailable', preview, message: preview.reason || 'This pod cannot be evicted.' }); return }
      if (!preview.previewToken || !preview.expiresAt || !(Date.parse(preview.expiresAt) > this.now())) { this.replace({ phase: 'unavailable', message: 'This confirmation has expired. Request a new preview.' }); return }
      this.replace({ phase: 'ready', preview, message: undefined })
    } catch (error) { if (this.current(operation) && !(error instanceof DOMException && error.name === 'AbortError')) this.replace({ phase: 'unavailable', message: actionMessage(error) }) }
  }
  private finish(operation: number, message: string) {
    if (!this.current(operation)) return
    this.abort = undefined
    this.replace({ phase: 'terminal', preview: undefined, message })
    this.ports.onTerminal?.(message)
    this.ports.onRefresh?.()
  }
  private begin() {
    this.cancelRequest()
    const controller = new AbortController()
    this.abort = controller
    this.scope!.signal.addEventListener('abort', () => {
      if (this.abort !== controller) return
      if (this.state.phase === 'submitting') this.ports.onUncertain?.()
      controller.abort()
    }, { once: true })
    return ++this.operation
  }
  private cancelRequest() { this.operation++; this.abort?.abort(); this.abort = undefined }
  private current(operation: number) { return operation === this.operation && !this.abort?.signal.aborted && !!this.scope?.isCurrent() }
  private validPreview() { const preview = this.state.preview; return !!preview && this.scope?.isCurrent() && preview.previewToken !== '' && Date.parse(preview.expiresAt) > this.now() }
  private replace(update: Partial<ActionState>) { this.state = { ...this.state, ...update }; this.listeners.forEach(listener => listener(this.state)) }
}

export function actionMessage(error: unknown) {
  if (!(error instanceof CompanionAPIError)) return 'Outcome unknown; refresh before deciding whether to try again.'
  switch (error.code) {
    case 'cluster_forbidden': return 'Cluster permissions do not allow this eviction.'
    case 'eviction_refused': return 'Eviction was refused by a disruption budget or cluster throttling.'
    case 'stale_resource': return 'This pod changed before the action was submitted.'
    case 'eviction_outcome_unknown': return 'Outcome unknown; refresh before deciding whether to try again.'
    case 'cluster_unavailable': return 'The cluster was unavailable before the eviction request was sent.'
    default: return error.message || 'This action is unavailable.'
  }
}

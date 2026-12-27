import { CompanionAPI, CompanionAPIError } from './api'
import type { ActionCatalog, ActionOption, ActionOutcome, ActionPreview, ActionTarget, ResourceIdentity } from './types'
import type { ViewScope } from './navigation'

export type OncallPhase = 'idle' | 'loading' | 'ready' | 'preparing' | 'selecting' | 'confirming' | 'submitting' | 'terminal' | 'unavailable'
export type OncallState = {
  phase: OncallPhase
  catalog?: ActionCatalog
  action?: ActionOption
  mode?: string
  replicas?: number
  preview?: ActionPreview
  outcome?: ActionOutcome
  requestId?: string
  message?: string
  lookupError?: string
}

// Keep the reviewed change with the result, never a preview or selection token.
export type ReviewedAction = Pick<ActionPreview, 'actionId' | 'label' | 'mode' | 'summary' | 'currentReplicas' | 'requestedReplicas'> & { target: ActionTarget }
function reviewed(preview?: ActionPreview): ReviewedAction | undefined {
  if (!preview || preview.targets.length !== 1) return
  const { actionId, label, mode, summary, currentReplicas, requestedReplicas } = preview
  return { actionId, label, mode, summary, currentReplicas, requestedReplicas, target: preview.targets[0] }
}

export type OncallPorts = {
  now?: () => number
  requestID?: () => string
  onOutcome?: (outcome: ActionOutcome, review?: ReviewedAction) => void
  onUnknown?: (requestId: string, identity: ResourceIdentity, review?: ReviewedAction) => void
  onBusyChange?: (busy: boolean) => void
  onRefresh?: () => void
}

const sameSource = (a: ResourceIdentity, b: ResourceIdentity) => a.context === b.context && a.group === b.group && a.version === b.version && a.resource === b.resource && a.namespace === b.namespace && a.name === b.name && a.uid === b.uid && a.resourceVersion === b.resourceVersion
// A recorded result belongs to a resource instance, not to the list/detail
// resourceVersion observed when its preview was made.  Keep preview checks
// strict, but let a later read of the same UID recover the recorded result.
const sameResultTarget = (a: ResourceIdentity, b: ResourceIdentity) => a.context === b.context && a.group === b.group && a.version === b.version && a.resource === b.resource && a.namespace === b.namespace && a.name === b.name && a.uid === b.uid

function matchesReview(result: ActionOutcome, review: ReviewedAction | undefined) {
  return !!result.target?.identity?.uid && (!review || result.actionId === review.actionId &&
    result.target.kind === review.target.kind && sameResultTarget(result.target.identity, review.target.identity))
}

// A result lookup must not replace a live selection, preview or submission.
// A failed catalog refresh still allows a read of the previous request.
export function canCheckOutcome(phase: OncallPhase) {
  return phase === 'ready' || phase === 'terminal' || phase === 'unavailable'
}

/** Owns the catalog -> preview -> one-target -> execute on-call flow. */
export class OncallController {
  private state: OncallState = { phase: 'idle' }
  private listeners = new Set<(state: OncallState) => void>()
  private operation = 0
  private abort?: AbortController
  private scope?: ViewScope
  private readonly now: () => number
  private readonly requestID: () => string

  constructor(private readonly api: CompanionAPI, private readonly ports: OncallPorts = {}) {
    this.now = ports.now || Date.now
    this.requestID = ports.requestID || (() => crypto.randomUUID())
  }
  subscribe(listener: (state: OncallState) => void) { this.listeners.add(listener); listener(this.state); return () => this.listeners.delete(listener) }
  snapshot() { return this.state }
  open(scope: ViewScope) {
    this.cancelRequest(); this.scope = scope; this.replace({ phase: 'loading', catalog: undefined, action: undefined, mode: undefined, preview: undefined, message: undefined, outcome: undefined, requestId: undefined, lookupError: undefined }); const operation = this.begin()
    void this.loadCatalog(operation)
  }
  choose(actionId: string, mode: string, replicas?: number) {
    const action = this.state.catalog?.actions.find(item => item.id === actionId)
    if (!action || !action.modes.some(item => item.id === mode) || this.state.phase === 'submitting') return
    this.replace({ phase: 'ready', action, mode, replicas: action.requiresReplicas ? replicas : undefined, preview: undefined, message: undefined })
  }
  setReplicas(replicas: number | undefined) { if (this.state.action?.requiresReplicas && this.state.phase === 'ready') this.replace({ replicas, message: undefined }) }
  async prepare(target?: ActionTarget) {
    const { action, mode, replicas } = this.state
    if (!action || !mode || !this.scope || this.state.phase !== 'ready' && this.state.phase !== 'selecting') return
    if (action.requiresReplicas && (!Number.isInteger(replicas) || replicas! < 0 || replicas! > 2147483647)) {
      this.replace({ message: 'Enter a whole replica count from 0 to 2147483647.' })
      return
    }
    const prior = this.state.preview
    if (target && (!prior?.requiresSelection || !prior.selectionToken ||
        !prior.targets.some(item => sameResultTarget(item.identity, target.identity)))) return
    if (target && !(Date.parse(prior!.expiresAt) > this.now())) {
      this.unavailable('The target selection expired. Refresh details to review again.')
      return
    }
    const operation = this.begin(); this.replace({ phase: 'preparing', message: undefined }); this.ports.onBusyChange?.(true)
    try {
      const body: { identity: ResourceIdentity; actionId: string; mode: string; replicas?: number; selectionToken?: string; targetUID?: string } = { identity: this.scope.identity, actionId: action.id, mode }
      if (action.requiresReplicas) body.replicas = replicas
      if (target) { body.selectionToken = prior!.selectionToken; body.targetUID = target.identity.uid }
      const preview = await this.api.request<ActionPreview>('POST', '/companion/api/v1/resource-actions/preview', { body, signal: this.abort!.signal })
      if (!this.current(operation)) return
      if (!sameSource(preview.identity, this.scope.identity) || preview.actionId !== action.id || preview.mode !== mode) { this.unavailable('This resource changed. Refresh before requesting an action.'); return }
      if (preview.requiresSelection) {
        if (target || preview.allowed || preview.previewToken || !preview.selectionToken || !preview.targets.length ||
            !(Date.parse(preview.expiresAt) > this.now()) || preview.targets.some(item => !item.identity.uid || item.identity.context !== this.scope!.identity.context) ||
            new Set(preview.targets.map(item => item.identity.uid)).size !== preview.targets.length) {
          this.unavailable('The server returned an invalid or expired target selection.')
          return
        }
        this.replace({ phase: 'selecting', preview }); return
      }
      if (!preview.allowed || !preview.previewToken || !preview.expiresAt || !(Date.parse(preview.expiresAt) > this.now()) || preview.targets.length !== 1) { this.unavailable(preview.reason || 'This action is not available.', preview); return }
      const proposed = preview.targets[0]
      if (!proposed.identity.uid || proposed.identity.context !== this.scope.identity.context ||
          target && (target.kind !== proposed.kind || !sameResultTarget(target.identity, proposed.identity)) ||
          action.requiresReplicas && (preview.requestedReplicas !== replicas || !sameResultTarget(proposed.identity, this.scope.identity))) {
        this.unavailable('The target or proposed change no longer matches the request. Refresh details.')
        return
      }
      this.replace({ phase: 'confirming', preview })
    } catch (error) { if (this.current(operation) && !(error instanceof DOMException && error.name === 'AbortError')) this.unavailable(messageFor(error)) }
    finally { if (this.current(operation) && !this.holdsDetailPolling()) this.ports.onBusyChange?.(false) }
  }
  cancel() { this.cancelRequest(); this.ports.onBusyChange?.(false); this.replace({ phase: 'ready', preview: undefined, message: undefined }) }
  async confirm() {
    const preview = this.state.preview
    if (this.state.phase !== 'confirming' || !preview) return
    if (!this.validPreview(preview)) { this.unavailable('This confirmation expired. Refresh details to get a new preview.'); return }
    const requestId = this.requestID()
    const operation = this.begin(); this.replace({ phase: 'submitting', requestId }); this.ports.onBusyChange?.(true)
    try {
      const outcome = await this.api.request<ActionOutcome>('POST', '/companion/api/v1/resource-actions/execute', { body: { previewToken: preview.previewToken, requestId }, signal: this.abort!.signal })
      if (!this.current(operation)) return
      if (!sameSource(outcome.identity, this.scope!.identity) || outcome.requestId !== requestId || !matchesReview(outcome, reviewed(preview))) { this.unknown(requestId); return }
      this.finish(outcome)
    } catch (error) {
      if (!this.current(operation) || error instanceof DOMException && error.name === 'AbortError') return
      if (definiteFailure(error)) this.finish(this.failedOutcome(requestId, error))
      else this.unknown(requestId)
    }
  }
  async recover(requestId: string, review?: ReviewedAction) {
    if (!this.scope || !requestId || !canCheckOutcome(this.state.phase)) return
    const rollback = this.state
    const operation = this.begin()
    this.replace({ phase: 'preparing', requestId, lookupError: undefined, message: 'Checking the recorded outcome…' })
    this.ports.onBusyChange?.(true)
    const unavailable = () => {
      this.ports.onBusyChange?.(false)
      this.replace({ ...rollback, lookupError: 'Could not verify this result. The last recorded outcome is still shown.' })
    }
    try {
      const outcome = await this.api.request<ActionOutcome>('GET', '/companion/api/v1/resource-actions/result', { query: { requestId }, signal: this.abort!.signal })
      if (!this.current(operation)) return
      if (!sameResultTarget(outcome.identity, this.scope.identity) || outcome.requestId !== requestId || !matchesReview(outcome, review)) {
        unavailable()
        return
      }
      this.finish(outcome, review)
    } catch (error) { if (this.current(operation) && !(error instanceof DOMException && error.name === 'AbortError')) unavailable() }
  }
  close() {
    const requestId = this.state.requestId
    const identity = this.scope?.identity
    const submitting = this.state.phase === 'submitting'
    const alreadyAborted = this.abort?.signal.aborted
    // Change phase before aborting so close owns the single uncertainty record.
    this.replace({ phase: 'idle' })
    this.cancelRequest(); this.ports.onBusyChange?.(false)
    if (submitting && !alreadyAborted && requestId && identity) this.ports.onUnknown?.(requestId, identity, reviewed(this.state.preview))
    this.scope = undefined; this.replace({ phase: 'idle', catalog: undefined, action: undefined, mode: undefined, preview: undefined, message: undefined })
  }
  private async loadCatalog(operation: number) {
    const identity = this.scope!.identity
    try {
      const catalog = await this.api.request<ActionCatalog>('GET', '/companion/api/v1/resource-actions', { query: identity, signal: this.abort!.signal })
      if (!this.current(operation)) return
      if (!sameSource(catalog.identity, identity)) { this.unavailable('This resource changed. Refresh before requesting an action.'); return }
      const action = catalog.actions[0]
      this.replace({ phase: 'ready', catalog, action, mode: action?.modes[0]?.id, replicas: action?.requiresReplicas ? action.currentReplicas : undefined, message: catalog.actions.length ? undefined : 'No supported on-call actions are available for this resource.' })
    } catch (error) { if (this.current(operation) && !(error instanceof DOMException && error.name === 'AbortError')) this.unavailable(messageFor(error)) }
  }
  private finish(outcome: ActionOutcome, review = reviewed(this.state.preview)) {
    this.abort = undefined
    this.ports.onBusyChange?.(false)
    this.replace({ phase: 'terminal', outcome, preview: undefined, message: outcome.message })
    this.ports.onOutcome?.(outcome, review)
    this.ports.onRefresh?.()
  }
  private unknown(requestId: string) {
    const identity = this.scope!.identity
    this.abort = undefined; this.ports.onBusyChange?.(false); this.ports.onUnknown?.(requestId, identity, reviewed(this.state.preview))
    this.replace({ phase: 'terminal', requestId, preview: undefined, message: 'Outcome unknown; check the recorded outcome before deciding whether to try again.' })
  }
  private failedOutcome(requestId: string, error: unknown): ActionOutcome {
    const apiError = error instanceof CompanionAPIError ? error : undefined
    const preview = this.state.preview!
    return { requestId, outcome: 'failed', identity: this.scope!.identity, target: preview.targets[0], actionId: preview.actionId, label: preview.label, message: messageFor(error), checkedAt: new Date(this.now()).toISOString(), errorCode: apiError?.code }
  }
  private begin() { this.cancelRequest(); const controller = new AbortController(); this.abort = controller; this.scope!.signal.addEventListener('abort', () => { if (this.abort !== controller) return; const requestId = this.state.requestId; if (this.state.phase === 'submitting' && requestId) this.ports.onUnknown?.(requestId, this.scope!.identity, reviewed(this.state.preview)); controller.abort() }, { once: true }); return ++this.operation }
  private cancelRequest() { this.operation++; this.abort?.abort(); this.abort = undefined }
  private current(operation: number) { return operation === this.operation && !this.abort?.signal.aborted && !!this.scope?.isCurrent() }
  private validPreview(preview: ActionPreview) { return this.scope?.isCurrent() && preview.previewToken !== '' && Date.parse(preview.expiresAt) > this.now() && preview.targets.length === 1 }
  private holdsDetailPolling() { return this.state.phase === 'selecting' || this.state.phase === 'confirming' || this.state.phase === 'submitting' }
  private unavailable(message: string, preview?: ActionPreview) { this.ports.onBusyChange?.(false); this.replace({ phase: 'unavailable', preview, message }) }
  private replace(next: Partial<OncallState>) { this.state = { ...this.state, ...next }; this.listeners.forEach(listener => listener(this.state)) }
}

function definiteFailure(error: unknown) {
  return error instanceof CompanionAPIError && error.status > 0 && error.status < 500 && error.code !== 'preview_unavailable' && error.code !== 'action_not_found'
}
export function messageFor(error: unknown) {
  if (!(error instanceof CompanionAPIError)) return 'Companion cannot be reached. The outcome may be unknown.'
  if (error.code === 'cluster_forbidden') return 'Cluster permissions do not allow this action.'
  if (error.code === 'stale_resource') return 'This resource changed before the action was submitted.'
  if (error.code === 'preview_unavailable') return 'This confirmation has expired. Request a new preview.'
  return error.message || 'This action could not be completed.'
}

import { type Ref, useEffect, useMemo, useRef, useState } from 'react'
import { useReviewDeadline } from './ActionReview'
import { formatWhen } from '../utils/formatting'
import { useActionFocus } from './useActionFocus'
import { canCheckOutcome, OncallController, type OncallState, type ReviewedAction } from './oncallController'
import type { CompanionAPI } from './api'
import type { ActionOption, ActionOutcome, ActionPreview, ActionTarget, ResourceIdentity } from './types'
import type { ViewScope } from './navigation'

type RecordedAction = { outcome?: ActionOutcome; review?: ReviewedAction }
export type RetainedResult = RecordedAction & {
  resultRef?: Ref<HTMLElement>
  requestId: string
  message: string
  identity: ResourceIdentity
  earlier?: RecordedAction[]
}
type Props = { scope: ViewScope; api: CompanionAPI; result?: RetainedResult; onOutcome: (outcome: ActionOutcome, review?: ReviewedAction) => void; onUnknown: (requestId: string, identity: ResourceIdentity, review?: ReviewedAction) => void; onBusyChange: (busy: boolean) => void; onRefresh: () => void }

export function ResourceActions({ scope, api, result, onOutcome, onUnknown, onBusyChange, onRefresh }: Props) {
  const ports = useRef({ onOutcome, onUnknown, onBusyChange, onRefresh })
  ports.current = { onOutcome, onUnknown, onBusyChange, onRefresh }
  const controller = useMemo(() => new OncallController(api, {
    onOutcome: (outcome, review) => ports.current.onOutcome(outcome, review),
    onUnknown: (requestId, identity, review) => ports.current.onUnknown(requestId, identity, review),
    onBusyChange: busy => ports.current.onBusyChange(busy),
    onRefresh: () => ports.current.onRefresh(),
  }), [api])
  const [state, setState] = useState<OncallState>(controller.snapshot())
  useEffect(() => { const unsubscribe = controller.subscribe(setState); return () => { unsubscribe() } }, [controller])
  useEffect(() => { controller.open(scope); return () => controller.close() }, [controller, scope])
  const focus = useActionFocus(state.phase)
  const [newAction, setNewAction] = useState(false)
  useEffect(() => setNewAction(false), [result?.requestId])
  const loading = state.phase === 'loading' || state.phase === 'idle'
  const unavailable = state.phase === 'unavailable'
  const actions = state.catalog?.actions || []
  if (!result) {
    if (loading) return state.phase === 'loading' ? <p role="status">Checking on-call actions…</p> : null
    if (unavailable) return <p className="companion-warning" role="status">{state.message}</p>
    if (!actions.length) return null
  }
  const action = state.action || actions[0]
  const mode = state.mode || action?.modes[0]?.id
  const preview = state.preview
  const resolved = result?.outcome?.outcome === 'accepted' || result?.outcome?.outcome === 'failed'
  const editing = state.phase === 'ready' && (!result || resolved)
  const form = editing && action && mode ? <ActionForm triggerRef={focus.trigger}
    state={state} action={action} mode={mode}
    onAction={id => {
      const choice = actions.find(item => item.id === id)
      if (choice) controller.choose(choice.id, choice.modes[0]?.id || '', choice.currentReplicas)
    }}
    onMode={value => controller.choose(action.id, value, state.replicas)}
    onReplicas={value => controller.setReplicas(value)}
    onPreview={() => void controller.prepare()} /> : null
  return <section className="companion-resource-actions" aria-label="On-call actions">
    <h2>On-call actions</h2>
    {result && <section ref={result.resultRef} tabIndex={-1} className="companion-action-result" aria-label="Recent action result">
      <ResultRow message={result.message} outcome={result.outcome} review={result.review} />
      {state.lookupError && <p role="alert" className="companion-warning">{state.lookupError}</p>}
      <button type="button" disabled={!canCheckOutcome(state.phase)} onClick={() => void controller.recover(result.requestId, result.review)}>
        Check outcome
      </button>
      {!!result.earlier?.length && <details className="phone-action-history">
        <summary>Earlier actions ({result.earlier.length})</summary>
        {result.earlier.map(item => <ResultRow key={item.outcome?.requestId} {...item} />)}
      </details>}
    </section>}
    {unavailable && <p className="companion-warning" role="status">{state.message}</p>}
    {form && result ? <details key={result.requestId} open={newAction} onToggle={event => setNewAction(event.currentTarget.open)}>
      <summary>New action</summary>{newAction ? form : null}
    </details> : form}
    {state.phase === 'selecting' && preview && <TargetChoice reviewRef={focus.review} preview={preview}
      onSelect={target => void controller.prepare(target)} onCancel={() => controller.cancel()} />}
    {state.phase === 'confirming' && preview && <ActionConfirmation reviewRef={focus.review}
      preview={preview} onCancel={() => controller.cancel()} onConfirm={() => void controller.confirm()} />}
    {state.phase === 'preparing' || state.phase === 'submitting'
      ? <p role="status">{state.message || (state.phase === 'submitting' ? 'Submitting action…' : 'Preparing the preview…')}</p> : null}
    {!result && state.phase === 'terminal' && state.message && <p className="companion-warning" role="status">{state.message}</p>}
  </section>
}

type ActionFormProps = {
  triggerRef: Ref<HTMLButtonElement>
  state: OncallState
  action: ActionOption
  mode: string
  onAction: (id: string) => void
  onMode: (mode: string) => void
  onReplicas: (count: number | undefined) => void
  onPreview: () => void
}

function ActionForm({ triggerRef, state, action, mode, onAction, onMode, onReplicas, onPreview }: ActionFormProps) {
  const disabled = state.phase !== 'ready'
  return <div className="companion-action-form">
    <label>Action
      <select aria-label="On-call action" value={action.id} onChange={event => onAction(event.target.value)} disabled={disabled}>
        {state.catalog?.actions.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
    </label>
    {action.modes.length > 1 && <label>Mode
      <select aria-label="On-call action mode" value={mode} onChange={event => onMode(event.target.value)} disabled={disabled}>
        {action.modes.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
    </label>}
    <p>{action.description}</p>
    {action.requiresReplicas && <label>Requested replicas
      <input aria-label="Requested replicas" type="number" min="0" max="2147483647" step="1" inputMode="numeric"
        value={state.replicas ?? ''} aria-invalid={!disabled && !!state.message} disabled={disabled}
        onChange={event => onReplicas(event.target.value === '' ? undefined : Number(event.target.value))} />
    </label>}
    {action.requiresReplicas && <small>Current replicas · {action.currentReplicas ?? 'Unknown'}</small>}
    {!disabled && state.message && <p className="companion-error" role="alert">{state.message}</p>}
    <button ref={triggerRef} type="button" onClick={onPreview} disabled={disabled}>Preview {action.label}</button>
  </div>
}

type ReviewProps = { reviewRef: Ref<HTMLElement>; preview: ActionPreview; onCancel: () => void }

function TargetRow({ target }: { target: ActionTarget }) {
  const { identity } = target
  return <span className="phone-action-target">
    <strong>{target.kind} · {identity.name}</strong>
    <span>{identity.context} · {identity.namespace || 'Cluster scoped'}</span>
    <span className="phone-target-uid">UID {identity.uid}</span>
    {target.pending && <small>Pending reconciliation</small>}
  </span>
}

const resultLabels = { failed: 'Failed', pending: 'Pending', accepted: 'Accepted', unknown: 'Unknown' }
function ResultRow({ outcome, review, message }: RecordedAction & { message?: string }) {
  const target = outcome?.target ?? review?.target
  const status = outcome?.outcome || 'unknown'
  return <article className="phone-action-result" data-outcome={status}>
    <div><strong>{outcome?.label || review?.label || 'Action'}</strong><strong>{resultLabels[status]}</strong></div>
    {target && <TargetRow target={target} />}
    {review?.requestedReplicas !== undefined && <p>Replicas {review.currentReplicas ?? '?'} → {review.requestedReplicas}</p>}
    <p role={message ? 'status' : undefined}>{message || outcome?.message}</p>
    {outcome?.checkedAt && <small>Checked <time dateTime={outcome.checkedAt}>{formatWhen(outcome.checkedAt)}</time></small>}
  </article>
}

function Deadline({ preview, label, expired }: { preview: ActionPreview; label: string; expired: boolean }) {
  return <div className="phone-review-status" data-blocked={expired}>
    <strong>{expired ? 'Review expired' : 'Version ' + preview.identity.resourceVersion}</strong>
    {!expired && <time dateTime={preview.expiresAt}>{label}</time>}
    {expired && <span role="alert">Cancel and preview again.</span>}
  </div>
}

function TargetChoice({ reviewRef, preview, onSelect, onCancel }: ReviewProps & { onSelect: (target: ActionTarget) => void }) {
  const deadline = useReviewDeadline(preview.expiresAt)
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const choices = preview.targets.filter(({ identity, kind }) =>
    !term || [identity.name, identity.namespace, identity.uid, identity.context, kind].some(value => value.toLowerCase().includes(term)))
  return <section ref={reviewRef} tabIndex={-1} className="companion-action-confirmation" aria-label="Choose one action target">
    <h2>Choose one target</h2>
    <Deadline preview={preview} {...deadline} />
    <p>{preview.summary || preview.label} · This review never runs a bulk action.</p>
    {preview.targets.length > 5 &&
      <input type="search" aria-label="Find action target" placeholder="Filter targets or UIDs" autoCapitalize="off"
        spellCheck={false} value={query} onChange={event => setQuery(event.target.value)} />}
    <ul className="phone-action-targets">
      {choices.map(target => <li key={target.identity.uid}>
        <button type="button" disabled={deadline.expired}
          aria-label={target.kind + ': ' + target.identity.name + ' · ' + (target.identity.namespace || 'Cluster scoped') + ' · ' + target.identity.context + ' · UID ' + target.identity.uid}
          onClick={() => onSelect(target)}>
          <TargetRow target={target} />
        </button>
      </li>)}
    </ul>
    {!choices.length && <p role="status">No matching targets.</p>}
    <button type="button" onClick={onCancel}>Cancel</button>
  </section>
}

function ActionConfirmation({ reviewRef, preview, onCancel, onConfirm }: ReviewProps & { onConfirm: () => void }) {
  const target = preview.targets[0]
  const deadline = useReviewDeadline(preview.expiresAt)
  return <section ref={reviewRef} tabIndex={-1} className="companion-action-confirmation" aria-label={preview.label + ' confirmation'}>
    <h2>Confirm {preview.label}</h2>
    <Deadline preview={preview} {...deadline} />
    <p>{preview.summary}</p>
    {target.identity.uid !== preview.identity.uid && <p className="phone-action-source">From {preview.identity.resource}/{preview.identity.name} · UID {preview.identity.uid}</p>}
    <TargetRow target={target} />
    {preview.currentReplicas !== undefined && <dl className="companion-vitals companion-replica-change">
      <div><dt>Current replicas</dt><dd>{preview.currentReplicas}</dd></div>
      <div><dt>Requested replicas</dt><dd>{preview.requestedReplicas}</dd></div>
    </dl>}
    {preview.requestedReplicas === 0 && <p className="companion-warning">Scaling to zero stops every replica of this workload.</p>}
    <div className="companion-detail-actions">
      <button type="button" onClick={onCancel}>Cancel</button>
      <button type="button" className="companion-danger" disabled={deadline.expired} onClick={onConfirm}>Confirm {preview.label}</button>
    </div>
  </section>
}

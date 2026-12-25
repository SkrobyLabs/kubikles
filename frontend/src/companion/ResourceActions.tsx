import { type Ref, useEffect, useMemo, useRef, useState } from 'react'
import { useActionFocus } from './useActionFocus'
import { canCheckOutcome, OncallController, type OncallState } from './oncallController'
import type { CompanionAPI } from './api'
import type { ActionOption, ActionOutcome, ActionPreview, ActionTarget, ResourceIdentity } from './types'
import type { ViewScope } from './navigation'

export type RetainedResult = { resultRef?: Ref<HTMLElement>; requestId: string; message: string; outcome?: ActionOutcome; identity: ResourceIdentity }
type Props = { scope: ViewScope; api: CompanionAPI; result?: RetainedResult; onOutcome: (outcome: ActionOutcome) => void; onUnknown: (requestId: string, identity: ResourceIdentity) => void; onBusyChange: (busy: boolean) => void; onRefresh: () => void }

export function ResourceActions({ scope, api, result, onOutcome, onUnknown, onBusyChange, onRefresh }: Props) {
  const ports = useRef({ onOutcome, onUnknown, onBusyChange, onRefresh })
  ports.current = { onOutcome, onUnknown, onBusyChange, onRefresh }
  const controller = useMemo(() => new OncallController(api, {
    onOutcome: outcome => ports.current.onOutcome(outcome),
    onUnknown: (requestId, identity) => ports.current.onUnknown(requestId, identity),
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
      <p role="status">{result.message}</p>
      <button type="button" disabled={!canCheckOutcome(state.phase)} onClick={() => void controller.recover(result.requestId)}>
        Check outcome
      </button>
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
      <input type="number" min="0" max="2147483647" step="1" inputMode="numeric"
        value={state.replicas ?? ''} aria-invalid={!disabled && !!state.message} disabled={disabled}
        onChange={event => onReplicas(event.target.value === '' ? undefined : Number(event.target.value))} />
    </label>}
    {!disabled && state.message && <p className="companion-error" role="alert">{state.message}</p>}
    <button ref={triggerRef} type="button" onClick={onPreview} disabled={disabled}>Preview {action.label}</button>
  </div>
}

type ReviewProps = { reviewRef: Ref<HTMLElement>; preview: ActionPreview; onCancel: () => void }

function TargetChoice({ reviewRef, preview, onSelect, onCancel }: ReviewProps & { onSelect: (target: ActionTarget) => void }) {
  return <section ref={reviewRef} tabIndex={-1} className="companion-action-confirmation" aria-label="Choose one action target">
    <h2>Choose one target</h2>
    <p>Choose a single resource to review. This never runs a bulk action.</p>
    <ul className="companion-container-list">
      {preview.targets.map(target => <li key={target.identity.uid}>
        <button type="button" onClick={() => onSelect(target)}>{target.kind}: {target.identity.name}</button>
        <span>{target.identity.namespace || 'Cluster scoped'} · {target.identity.context}</span>
      </li>)}
    </ul>
    <button type="button" onClick={onCancel}>Cancel</button>
  </section>
}

function ActionConfirmation({ reviewRef, preview, onCancel, onConfirm }: ReviewProps & { onConfirm: () => void }) {
  const target = preview.targets[0]
  return <section ref={reviewRef} tabIndex={-1} className="companion-action-confirmation" aria-label={preview.label + ' confirmation'}>
    <h2>Confirm {preview.label}</h2>
    <p>{preview.summary}</p>
    <dl>
      <dt>Context</dt><dd>{preview.identity.context}</dd>
      <dt>Kind</dt><dd>{target.kind}</dd>
      <dt>Namespace</dt><dd>{target.identity.namespace || 'Cluster scoped'}</dd>
      <dt>Name</dt><dd>{target.identity.name}</dd>
      <dt>UID</dt><dd>{target.identity.uid}</dd>
    </dl>
    {preview.currentReplicas !== undefined && <dl className="companion-vitals companion-replica-change">
      <div><dt>Current replicas</dt><dd>{preview.currentReplicas}</dd></div>
      <div><dt>Requested replicas</dt><dd>{preview.requestedReplicas}</dd></div>
    </dl>}
    {preview.requestedReplicas === 0 && <p className="companion-warning">Scaling to zero stops every replica of this workload.</p>}
    <div className="companion-detail-actions">
      <button type="button" onClick={onCancel}>Cancel</button>
      <button type="button" className="companion-danger" onClick={onConfirm}>Confirm {preview.label}</button>
    </div>
  </section>
}

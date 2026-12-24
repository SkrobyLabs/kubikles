import { useEffect, useMemo, useRef, useState } from 'react'
import { OncallController, type OncallState } from './oncallController'
import type { CompanionAPI } from './api'
import type { ActionOutcome, ResourceIdentity } from './types'
import type { ViewScope } from './navigation'

type RetainedResult = { requestId: string; message: string; outcome?: ActionOutcome; identity: ResourceIdentity }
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
  if (state.phase === 'loading' || state.phase === 'idle') return state.phase === 'loading' ? <p role="status">Checking on-call actions…</p> : null
  if (state.phase === 'unavailable') return <p className="companion-warning" role="status">{state.message}</p>
  const actions = state.catalog?.actions || []
  if (!actions.length && !result) return null
  const action = state.action || actions[0]
  const mode = state.mode || action?.modes[0]?.id
  return <section className="companion-resource-actions" aria-label="On-call actions">
    <h2>On-call actions</h2>
    {result ? <section className="companion-action-result" aria-label="Recent action result"><p>{result.message}</p><button type="button" onClick={() => void controller.recover(result.requestId)} disabled={state.phase === 'preparing' || state.phase === 'submitting'}>Check outcome</button></section> : null}
    {actions.length && action && mode ? <ActionForm state={state} action={action.id} mode={mode} onAction={id => { const choice = actions.find(item => item.id === id)!; controller.choose(choice.id, choice.modes[0]?.id || '', choice.currentReplicas) }} onMode={value => controller.choose(action.id, value, state.replicas)} onReplicas={value => controller.setReplicas(value)} onPreview={() => void controller.prepare()} /> : null}
    {state.phase === 'selecting' && state.preview ? <TargetChoice state={state} onSelect={uid => { const target = state.preview!.targets.find(item => item.identity.uid === uid); if (target) void controller.prepare(target) }} onCancel={() => controller.cancel()} /> : null}
    {state.phase === 'confirming' && state.preview ? <ActionConfirmation state={state} onCancel={() => controller.cancel()} onConfirm={() => void controller.confirm()} /> : null}
    {state.phase === 'preparing' || state.phase === 'submitting' ? <p role="status">{state.message || (state.phase === 'submitting' ? 'Submitting one deliberate action…' : 'Preparing the exact target…')}</p> : null}
    {state.phase === 'terminal' && state.message ? <p className="companion-warning" role="status">{state.message}</p> : null}
  </section>
}

function ActionForm({ state, action, mode, onAction, onMode, onReplicas, onPreview }: { state: OncallState; action: string; mode: string; onAction: (value: string) => void; onMode: (value: string) => void; onReplicas: (value: number | undefined) => void; onPreview: () => void }) {
  const selected = state.catalog!.actions.find(item => item.id === action)!
  return <div className="companion-action-form">
    <label>Action<select aria-label="On-call action" value={action} onChange={event => onAction(event.target.value)} disabled={state.phase !== 'ready'}>{state.catalog!.actions.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
    {selected.modes.length > 1 ? <label>Mode<select aria-label="On-call action mode" value={mode} onChange={event => onMode(event.target.value)} disabled={state.phase !== 'ready'}>{selected.modes.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label> : null}
    <p>{selected.description}</p>
    {selected.requiresReplicas ? <label>Requested replicas<input aria-label="Requested replicas" type="number" min="0" max="2147483647" step="1" value={state.replicas ?? ''} inputMode="numeric" aria-invalid={state.phase === 'ready' && !!state.message} onChange={event => onReplicas(event.target.value === '' ? undefined : Number(event.target.value))} disabled={state.phase !== 'ready'} /></label> : null}
    {state.phase === 'ready' && state.message ? <p className="companion-error" role="alert">{state.message}</p> : null}
    <button type="button" onClick={onPreview} disabled={state.phase !== 'ready'}>Preview {selected.label}</button>
  </div>
}

function TargetChoice({ state, onSelect, onCancel }: { state: OncallState; onSelect: (uid: string) => void; onCancel: () => void }) {
  return <section className="companion-action-confirmation" aria-label="Choose one action target"><h2>Choose one target</h2><p>The server prepared these exact candidates. Choose one; this never runs a bulk action.</p><ul className="companion-container-list">{state.preview!.targets.map(target => <li key={target.identity.uid}><button type="button" onClick={() => onSelect(target.identity.uid)}>{target.kind}: {target.identity.name}</button><span>{target.identity.namespace || 'Cluster scoped'} · {target.identity.context}</span></li>)}</ul><button type="button" onClick={onCancel}>Cancel</button></section>
}

function ActionConfirmation({ state, onCancel, onConfirm }: { state: OncallState; onCancel: () => void; onConfirm: () => void }) {
  const preview = state.preview!
  const target = preview.targets[0]
  return <section className="companion-action-confirmation" aria-label={`${preview.label} confirmation`}><h2>Confirm {preview.label}</h2><p>{preview.summary}</p><dl><dt>Context</dt><dd>{preview.identity.context}</dd><dt>Kind</dt><dd>{target.kind}</dd><dt>Namespace</dt><dd>{target.identity.namespace || 'Cluster scoped'}</dd><dt>Name</dt><dd>{target.identity.name}</dd><dt>UID</dt><dd>{target.identity.uid}</dd>{preview.currentReplicas !== undefined ? <><dt>Current replicas</dt><dd>{preview.currentReplicas}</dd><dt>Requested replicas</dt><dd>{preview.requestedReplicas}</dd></> : null}</dl>{preview.requestedReplicas === 0 ? <p>Scaling to zero stops all requested replicas.</p> : null}<div className="companion-detail-actions"><button type="button" onClick={onCancel}>Cancel</button><button type="button" className="companion-danger" onClick={onConfirm}>Confirm {preview.label}</button></div></section>
}

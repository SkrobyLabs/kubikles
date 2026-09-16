import { useEffect, useMemo, useState } from 'react'
import { ActionController, type ActionState } from './actionController'
import type { CompanionAPI } from './api'
import type { ViewScope } from './navigation'

type Props = { scope: ViewScope; api: CompanionAPI; onRefresh: () => void; onTerminal?: (message: string) => void; onUncertain?: () => void }

export function PodActions({ scope, api, onRefresh, onTerminal, onUncertain }: Props) {
  const controller = useMemo(() => new ActionController(api, { onRefresh, onTerminal, onUncertain }), [api, onRefresh, onTerminal, onUncertain])
  const [state, setState] = useState<ActionState>(controller.snapshot())
  useEffect(() => controller.subscribe(setState), [controller])
  useEffect(() => { controller.open(scope); return () => controller.close() }, [controller, scope])
  if (state.phase === 'loading' || state.phase === 'idle') return state.phase === 'loading' ? <p role="status">Checking Evict/Kill availability…</p> : null
  if (state.phase === 'unavailable') return <p className="companion-warning" role="status">{state.message}</p>
  if (state.phase === 'terminal') return <p className="companion-warning" role="status">{state.message}</p>
  const preview = state.preview
  if (!preview) return null
  if (state.phase === 'ready') return <button type="button" onClick={() => controller.ask()}>{preview.action}</button>
  return <ActionConfirmation preview={preview} submitting={state.phase === 'submitting'} onCancel={() => controller.cancel()} onConfirm={() => void controller.confirm()} />
}

export function ActionConfirmation({ preview, submitting, onCancel, onConfirm }: { preview: NonNullable<ActionState['preview']>; submitting: boolean; onCancel: () => void; onConfirm: () => void }) {
  const owner = preview.owner ? `${preview.owner.kind}/${preview.owner.name}` : 'No controller owner'
  return <section className="companion-action-confirmation" aria-label={`${preview.action} confirmation`}>
    <h2>Confirm {preview.action}</h2>
    <p>{preview.action} requests graceful Kubernetes eviction. A controller may replace this pod; acceptance does not confirm termination.</p>
    <dl><dt>Context</dt><dd>{preview.identity.context}</dd><dt>Namespace</dt><dd>{preview.identity.namespace}</dd><dt>Pod</dt><dd>{preview.identity.name}</dd><dt>Owner</dt><dd>{owner}</dd></dl>
    <div className="companion-detail-actions"><button type="button" onClick={onCancel} disabled={submitting}>Cancel</button><button type="button" onClick={onConfirm} disabled={submitting}>{submitting ? 'Submitting…' : `Confirm ${preview.action}`}</button></div>
  </section>
}

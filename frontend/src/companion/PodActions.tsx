import { type Ref, useEffect, useMemo, useRef, useState } from 'react'
import { useActionFocus } from './useActionFocus'
import { ActionController, type ActionState } from './actionController'
import type { CompanionAPI } from './api'
import type { ViewScope } from './navigation'

type Props = { scope: ViewScope; api: CompanionAPI; onRefresh: () => void; onTerminal?: (message: string) => void; onUncertain?: () => void; onBusyChange?: (busy: boolean) => void }

export function PodActions({ scope, api, onRefresh, onTerminal, onUncertain, onBusyChange }: Props) {
  const ports = useRef({ onRefresh, onTerminal, onUncertain, onBusyChange })
  ports.current = { onRefresh, onTerminal, onUncertain, onBusyChange }
  const controller = useMemo(() => new ActionController(api, {
    onRefresh: () => ports.current.onRefresh(),
    onTerminal: message => ports.current.onTerminal?.(message),
    onUncertain: () => ports.current.onUncertain?.(),
  }), [api])
  const [state, setState] = useState<ActionState>(controller.snapshot())
  const focus = useActionFocus(state.phase)
  useEffect(() => {
    const unsubscribe = controller.subscribe(next => {
      setState(next)
      ports.current.onBusyChange?.(next.phase === 'confirming' || next.phase === 'submitting')
    })
    return () => { unsubscribe(); ports.current.onBusyChange?.(false) }
  }, [controller])
  useEffect(() => { controller.open(scope); return () => controller.close() }, [controller, scope])
  if (state.phase === 'loading' || state.phase === 'idle') return state.phase === 'loading' ? <p role="status">Checking Evict/Kill availability…</p> : null
  if (state.phase === 'unavailable') return <p className="companion-warning" role="status">{state.message}</p>
  if (state.phase === 'terminal') return <p className="companion-warning" role="status">{state.message}</p>
  const preview = state.preview
  if (!preview) return null
  if (state.phase === 'ready') return <button ref={focus.trigger} type="button" className="companion-danger" onClick={() => controller.ask()}>{preview.action}</button>
  return <ActionConfirmation reviewRef={focus.review} preview={preview} submitting={state.phase === 'submitting'} onCancel={() => controller.cancel()} onConfirm={() => void controller.confirm()} />
}

export function ActionConfirmation({ reviewRef, preview, submitting, onCancel, onConfirm }: { reviewRef?: Ref<HTMLElement>; preview: NonNullable<ActionState['preview']>; submitting: boolean; onCancel: () => void; onConfirm: () => void }) {
  const owner = preview.owner ? `${preview.owner.kind}/${preview.owner.name}` : 'No controller owner'
  const dialog = useRef<HTMLDialogElement>(null)
  const [reviewed, setReviewed] = useState(false)
  useEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    return () => modal.close()
  }, [])
  return <dialog ref={dialog} className="companion-eviction" aria-label="Review pod removal"
    onCancel={event => { event.preventDefault(); if (!submitting) onCancel() }}>
    <section ref={reviewRef} tabIndex={-1} aria-label={`${preview.action} confirmation`}>
      <div className="companion-review-body">
        <h2>Confirm {preview.action}</h2>
        <dl>
          <dt>Context</dt><dd>{preview.identity.context}</dd>
          <dt>Namespace</dt><dd>{preview.identity.namespace}</dd>
          <dt>Pod</dt><dd>{preview.identity.name}</dd>
          <dt>Owner</dt><dd>{owner}</dd>
          <dt>UID</dt><dd>{preview.identity.uid}</dd>
        </dl>
        <p>{preview.action} requests graceful Kubernetes eviction. A controller may replace this pod.
          A disruption budget can prevent eviction. Acceptance does not confirm termination.</p>
        <label><input type="checkbox" checked={reviewed} disabled={submitting}
          onChange={event => setReviewed(event.target.checked)} />I reviewed this target</label>
      </div>
      <div className="companion-detail-actions">
        <button type="button" onClick={onCancel} disabled={submitting}>Cancel</button>
        <button type="button" className="companion-danger" onClick={onConfirm}
          disabled={!reviewed || submitting}>{submitting ? 'Submitting…' : `Confirm ${preview.action}`}</button>
      </div>
    </section>
  </dialog>
}

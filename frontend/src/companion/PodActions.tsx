import { type Ref, useEffect, useMemo, useRef, useState } from 'react'
import { HoldToConfirm, useReviewDeadline } from './ActionReview'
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
  if (state.phase === 'ready') return <button ref={focus.trigger} type="button" className="companion-danger" onClick={() => void controller.ask()}>{preview.action}</button>
  return <ActionConfirmation reviewRef={focus.review} preview={preview} submitting={state.phase === 'submitting'}
    checked={state.verified} checking={state.checking} error={state.message} recheck={() => void controller.recheck()}
    onCancel={() => controller.cancel()} onConfirm={() => void controller.confirm()} />
}

type ConfirmationProps = {
  reviewRef?: Ref<HTMLElement>
  preview: NonNullable<ActionState['preview']>
  submitting: boolean
  checked?: boolean
  checking?: boolean
  error?: string
  recheck?: () => void
  onCancel: () => void
  onConfirm: () => void
}
export function ActionConfirmation({ reviewRef, preview, submitting, checked, checking, error, recheck, onCancel, onConfirm }: ConfirmationProps) {
  const owner = preview.owner ? `${preview.owner.kind}/${preview.owner.name}` : 'No controller owner'
  const dialog = useRef<HTMLDialogElement>(null)
  const [reviewed, setReviewed] = useState(false)
  const [typed, setTyped] = useState(false)
  const [name, setName] = useState('')
  const { expired, label } = useReviewDeadline(preview.expiresAt)
  const ready = checked && !checking && !error && !expired && !submitting
  useEffect(() => {
    if (!ready) { setReviewed(false); setName('') }
  }, [ready])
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
        <div className="phone-review-status" data-blocked={!!error || expired}>
          <strong role="status">{submitting ? 'Request in progress' : checking ? 'Rechecking pod…' :
            error ? 'Review blocked' : expired ? 'Review expired' : 'Target verified'}</strong>
          {ready && <time dateTime={preview.expiresAt}>{label}</time>}
        </div>
        <dl>
          <dt>Context</dt><dd>{preview.identity.context}</dd>
          <dt>Namespace</dt><dd>{preview.identity.namespace}</dd>
          <dt>Pod</dt><dd>{preview.identity.name}</dd>
          <dt>Owner</dt><dd>{owner}</dd>
          <dt>Pod UID</dt><dd>{preview.identity.uid}</dd>
          <dt>Version</dt><dd>{preview.identity.resourceVersion}</dd>
        </dl>
        <p>{preview.action} requests graceful Kubernetes eviction. {preview.owner
          ? 'A controller may replace this pod.' : 'This pod may stay down.'}
          {' '}A disruption budget may block it. Acceptance does not confirm termination.</p>
        {(error || expired) && !checking && !submitting ? <div className="companion-warning">
          <p role="alert">{error || 'Recheck the pod to continue. Nothing was submitted.'}</p>
          {recheck && <button type="button" onClick={recheck}>Recheck pod</button>}
        </div> : <>
          <label><input type="checkbox" checked={reviewed} disabled={!ready}
            onChange={event => setReviewed(event.target.checked)} />I reviewed this target</label>
          {typed ? <label className="phone-typed">Type {preview.identity.name} to confirm
            <input type="text" value={name} disabled={!ready || !reviewed} autoCapitalize="off" spellCheck={false}
              autoComplete="off" onChange={event => setName(event.target.value)} />
          </label> : null}
          <button className="phone-manual" type="button" disabled={submitting} onClick={() => { setTyped(!typed); setName('') }}>
            {typed ? 'Use hold to confirm' : 'Type the pod name instead'}
          </button>
        </>}
      </div>
      {!typed && <small id="phone-hold-help">Hold 1.2s, then release. Slide off to cancel.</small>}
      <div className="companion-detail-actions">
        <button type="button" onClick={onCancel} disabled={submitting}>Cancel</button>
        {typed ? <button type="button" className="companion-danger" onClick={onConfirm}
          disabled={!reviewed || !ready || name !== preview.identity.name}>{submitting ? 'Submitting…' : `Confirm ${preview.action}`}</button>
          : <HoldToConfirm action={preview.action} disabled={!ready || !reviewed} submitting={submitting} onConfirm={onConfirm} />}
      </div>
    </section>
  </dialog>
}

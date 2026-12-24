import { useEffect, useRef } from 'react'
import type { ActionPhase } from './actionController'
import type { OncallPhase } from './oncallController'

// A newly inserted confirmation can land below a phone's fold. Focus the
// review itself so another Enter cannot submit it. Restore the originating
// control on Cancel, and leave focus alone during background refreshes.
export function useActionFocus(phase: ActionPhase | OncallPhase) {
  const trigger = useRef<HTMLButtonElement>(null)
  const review = useRef<HTMLElement>(null)
  const previous = useRef(phase)
  useEffect(() => {
    const prior = previous.current
    previous.current = phase
    const opening = phase === 'selecting' || phase === 'confirming'
    const cancelled = phase === 'ready' && (prior === 'selecting' || prior === 'confirming')
    const target = opening ? review.current : cancelled ? trigger.current : null
    if (!target || target.closest('[inert]')) return
    const group = cancelled && target.closest('details')
    if (group && !group.open) group.open = true
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: cancelled ? 'nearest' : 'start' })
  }, [phase])
  return { trigger, review }
}

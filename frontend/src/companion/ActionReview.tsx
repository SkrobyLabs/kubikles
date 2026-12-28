import { useEffect, useRef, useState, type PointerEvent } from 'react'

export function useReviewDeadline(expiresAt: string) {
  const deadline = Date.parse(expiresAt)
  const [now, setNow] = useState(Date.now)
  const remaining = Math.ceil((deadline - now) / 1000)
  useEffect(() => {
    if (!Number.isFinite(deadline) || deadline <= Date.now()) { setNow(Date.now()); return }
    setNow(Date.now())
    const timer = window.setInterval(() => {
      const time = Date.now()
      setNow(time)
      if (time >= deadline) window.clearInterval(timer)
    }, 500)
    return () => window.clearInterval(timer)
  }, [deadline])
  const expired = !Number.isFinite(remaining) || remaining <= 0
  const label = expired ? 'Review expired' : remaining > 120 ? 'Expires at ' + new Date(deadline).toLocaleTimeString() : 'Expires in ' + remaining + 's'
  return { expired, label }
}

const holdMs = 1200

// Commit on release, so leaving the button, switching apps or pressing Escape
// cancels the gesture even after the visual countdown has finished.
export function HoldToConfirm({ action, disabled, submitting, onConfirm }: {
  action: string; disabled: boolean; submitting: boolean; onConfirm: () => void
}) {
  const hold = useRef<{ source: number | string; start: number; timer: number }>()
  const [stage, setStage] = useState<'waiting' | 'holding' | 'release'>('waiting')
  const [hint, setHint] = useState(false)
  function reset() {
    if (!hold.current) return
    window.clearTimeout(hold.current.timer)
    hold.current = undefined
    setStage('waiting')
  }
  useEffect(() => {
    if (disabled) reset()
    const changed = () => { if (document.visibilityState !== 'visible') reset() }
    window.addEventListener('blur', reset)
    document.addEventListener('visibilitychange', changed)
    return () => {
      window.removeEventListener('blur', reset)
      document.removeEventListener('visibilitychange', changed)
      reset()
    }
  }, [disabled])
  function start(source: string | number) {
    if (disabled || submitting || hold.current) return
    setStage('holding')
    setHint(false)
    hold.current = { source, start: performance.now(), timer: window.setTimeout(() => setStage('release'), holdMs) }
  }
  function finish(source: string | number) {
    if (hold.current?.source !== source) return
    const elapsed = performance.now() - hold.current.start
    reset()
    if (disabled || submitting || document.visibilityState !== 'visible') return
    if (elapsed >= holdMs) onConfirm()
    else setHint(true)
  }
  function inside(event: PointerEvent<HTMLButtonElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom
  }
  return <button type="button" className="companion-danger phone-hold" disabled={disabled || submitting} data-stage={stage}
    style={{ '--hold-time': holdMs + 'ms' } as React.CSSProperties}
    aria-label={'Hold to confirm ' + action} aria-describedby="phone-hold-help"
    onContextMenu={event => event.preventDefault()}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      start(event.pointerId)
    }}
    onPointerMove={event => { if (hold.current?.source === event.pointerId && !inside(event)) reset() }}
    onPointerUp={event => inside(event) ? finish(event.pointerId) : reset()}
    onPointerCancel={reset} onLostPointerCapture={reset} onBlur={reset}
    onKeyDown={event => {
      if (event.key === 'Escape') reset()
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        if (!event.repeat) start(event.key)
      }
    }}
    onKeyUp={event => finish(event.key)}>
    <span>{submitting ? 'Submitting…' : stage === 'release' ? 'Release to confirm' : stage === 'holding' ? 'Keep holding…'
      : hint ? 'Hold for 1.2 seconds' : 'Hold to confirm ' + action}</span>
  </button>
}

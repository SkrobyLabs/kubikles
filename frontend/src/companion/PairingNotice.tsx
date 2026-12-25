import { useEffect, useRef, useState } from 'react'
import { pairingCookieDays } from './pairingExpiry'

export function PairingNotice({ expiresAt, onRenew }: { expiresAt?: string; onRenew: () => Promise<boolean> }) {
  const [now, setNow] = useState(Date.now)
  const notice = useRef<HTMLDivElement>(null)
  const [renewing, setRenewing] = useState(false)
  const [attempted, setAttempted] = useState<string>()
  useEffect(() => {
    if (!expiresAt) return
    const timer = window.setInterval(() => setNow(Date.now()), 60 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [expiresAt])
  const days = pairingCookieDays(expiresAt, now)
  const visible = days !== undefined
  useEffect(() => {
    // The sticky search bar must clear the banner even when its text wraps.
    const node = notice.current
    if (!node?.closest('.companion-header')) return
    const style = document.documentElement.style
    const measure = () => style.setProperty('--notice-height', node.offsetHeight + 'px')
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => { observer.disconnect(); style.removeProperty('--notice-height') }
  }, [visible])
  if (days === undefined) return null
  const renew = async () => {
    setRenewing(true)
    try {
      if (await onRenew()) setAttempted(expiresAt)
    } finally { setRenewing(false) }
  }
  return <div ref={notice} className="companion-warning companion-pair-notice" role="status">
    <span>{days === 0 ? 'Your browser sign-in may have expired.' : 'Your browser sign-in expires in ' + days + (days === 1 ? ' day.' : ' days.')}
      {attempted === expiresAt && !renewing && ' Renewal failed. Check Kubikles and try again.'}</span>
    <button type="button" disabled={renewing} onClick={renew}>{renewing ? 'Renewing…' : 'Renew now'}</button>
  </div>
}

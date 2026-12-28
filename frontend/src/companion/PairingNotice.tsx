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
  const renewed = !!attempted && !!expiresAt && Date.parse(expiresAt) > Date.parse(attempted)
  const visible = days !== undefined || renewed
  useEffect(() => {
    if (!renewed) return
    const timer = window.setTimeout(() => setAttempted(undefined), 4500)
    return () => window.clearTimeout(timer)
  }, [renewed])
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
  if (renewed && expiresAt) return <div ref={notice} className="companion-pair-notice" data-renewed role="status">
    Sign-in renewed until {new Date(expiresAt).toLocaleDateString()}.
  </div>
  if (days === undefined) return null
  const renew = async () => {
    setRenewing(true)
    try {
      await onRenew()
    } catch {
      // Keep the retry control in place when a request fails before validation.
    } finally {
      setAttempted(expiresAt)
      setRenewing(false)
    }
  }
  return <div ref={notice} className="companion-warning companion-pair-notice" role="status">
    <span>{days === 0 ? 'Your browser sign-in may have expired.' : 'Your browser sign-in expires in ' + days + (days === 1 ? ' day.' : ' days.')}
      {attempted && !renewing && ' Renewal failed. Check Kubikles and try again.'}</span>
    <button type="button" disabled={renewing} onClick={renew}>{renewing ? 'Renewing…' : 'Renew now'}</button>
  </div>
}

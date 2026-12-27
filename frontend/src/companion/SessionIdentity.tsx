import { useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import type { SessionInfo } from './types'

type Identity = Omit<SessionInfo, 'csrfToken'>

function absoluteDate(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Unavailable'
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23' })
}

function IdentityDetails({ session, context }: { session: Identity; context?: string }) {
  const https = window.location.protocol === 'https:'
  const fingerprint = session.serverFingerprint
  return <section className="phone-identity" aria-label="Desktop connection">
    <div className="companion-connection" data-https={https}>
      <Icon name={https ? 'lock' : 'warning'} />
      <div><strong>{https ? 'Connected over HTTPS' : 'Connected without HTTPS'}</strong>
        <small>{window.location.origin}</small></div>
    </div>
    <dl>
      <div><dt>This phone</dt><dd>{session.label || session.browser || 'Current browser'}</dd></div>
      <div><dt>Context</dt><dd>{context || session.initialContext || 'Choose after pairing'}</dd></div>
      <div><dt>Sign-in expires</dt><dd>{absoluteDate(session.cookieExpiresAt)}</dd></div>
      <div><dt>Paired</dt><dd>{absoluteDate(session.pairedAt)}</dd></div>
      <div className="phone-fingerprint"><dt>Desktop certificate · SHA-256</dt>
        <dd><code>{fingerprint ? fingerprint.match(/.{1,4}/g)?.join(' ') : 'Unavailable'}</code></dd>
      </div>
    </dl>
  </section>
}

export function ConfirmDesktop({ session, confirm, logout }: {
  session: Identity; confirm: () => void; logout: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  return <main className="companion-gate phone-review">
    <div className="companion-brand"><Icon name="pods" size={25} /><h1>Kubikles Companion</h1></div>
    <h2 tabIndex={-1} ref={heading}>Confirm desktop</h2>
    <p>Compare the address and fingerprint with <strong>Link phone</strong> on your computer. Disconnect if they differ.</p>
    <IdentityDetails session={session} />
    <p className="companion-gate-status">This phone can use the desktop’s cluster access. Changing context here leaves the desktop unchanged.</p>
    <button type="button" className="companion-primary" onClick={confirm}>Confirm and continue</button>
    <button type="button" onClick={logout}>Disconnect this phone</button>
  </main>
}

export function SessionSettings({ session, context, logout }: {
  session?: Identity; context: string; logout: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const start = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (confirm) cancel.current?.focus() }, [confirm])

  function dismiss() {
    setConfirm(false)
    requestAnimationFrame(() => start.current?.focus())
  }

  return <>
    {session && <IdentityDetails session={session} context={context} />}
    <details>
      <summary>Connection diagnostics</summary>
      <p>Open Debug Logs on the desktop, refresh here, and look for Companion entries in the Kubernetes (k8s) category.</p>
      {session?.browser && <p>{session.browser} · Last seen {absoluteDate(session.lastSeen)}</p>}
    </details>
    <div className="phone-signout" onKeyDown={event => {
      if (confirm && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismiss() }
    }}>
      {confirm ? <section aria-label="Confirm logout">
        <h3>Disconnect {session?.label || 'this phone'}?</h3>
        <p>This ends the session for this browser, including its other tabs. Scan a new invitation to reconnect.</p>
        <div>
          <button type="button" ref={cancel} onClick={dismiss}>Cancel</button>
          <button type="button" className="companion-danger" onClick={logout}>Confirm log out</button>
        </div>
      </section> : <>
        <p>Logging out disconnects this phone. Scan a new invitation to reconnect.</p>
        <button type="button" className="companion-danger" ref={start} onClick={() => setConfirm(true)}>Log out</button>
      </>}
    </div>
  </>
}

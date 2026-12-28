import { CompanionAPI, CompanionAPIError } from './api'
import type { SessionInfo } from './types'

export type SessionPhase = 'booting' | 'pairing' | 'authenticated' | 'reconnecting' | 'unauthenticated' | 'logoutPending'
export type GateReason = 'ready' | 'invitation' | 'ended' | 'signedOut' | 'unreachable'
export type SessionState = { phase: SessionPhase; reviewDesktop?: boolean; gate?: GateReason; session?: Omit<SessionInfo, 'csrfToken'>; generation: number; connected: boolean; message?: string }
export type SessionEvent = Pick<EventSource, 'close' | 'onerror' | 'onmessage'>
export type SessionPorts = {
  api?: CompanionAPI
  hash?: () => string
  replaceURL?: () => void
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  eventSource?: () => SessionEvent
  onClear?: () => void
  isVisible?: () => boolean
  setTimer?: (callback: () => void, delay: number) => TimerHandle
  clearTimer?: (timer: TimerHandle) => void
}

type TimerHandle = ReturnType<typeof setTimeout> | number

const logoutLatch = 'kubikles.companion.logoutPending'
const invitationHash = /^#pair=([A-Za-z0-9_-]{16,512})$/
const publicSession = (session: SessionInfo): Omit<SessionInfo, 'csrfToken'> => {
  const { csrfToken: _csrfToken, ...safe } = session
  return safe
}

/** Owns non-persistent browser session state and its cancellation boundary. */
export class SessionController {
  private readonly api: CompanionAPI
  private readonly ports: SessionPorts
  private state: SessionState = { phase: 'booting', generation: 0, connected: false }
  private listeners = new Set<(state: SessionState) => void>()
  private events?: SessionEvent
  private probe?: Promise<boolean>
  private logoutRetry?: Promise<boolean>
  private reconnectTimer?: TimerHandle
  private reconnectAttempt = 0
  private pairedTokens = new Set<string>()
  private pairing?: Promise<void>
  private destroyed = false
  private memoryLatch?: boolean

  constructor(ports: SessionPorts = {}) {
    this.ports = ports
    this.api = ports.api || new CompanionAPI(fetch, generation => this.invalidate(generation, 'Your session has ended. Pair again from Kubikles.'))
    this.api.setUnauthenticatedHandler(generation => this.invalidate(generation, 'Your session has ended. Pair again from Kubikles.'))
  }

  get client() { return this.api }

  subscribe(listener: (state: SessionState) => void) { this.listeners.add(listener); listener(this.state); return () => this.listeners.delete(listener) }
  snapshot() { return this.state }

  private publish(next: Partial<SessionState>) {
    this.state = { ...this.state, ...next }
    if (this.state.phase !== 'unauthenticated') this.state.gate = undefined
    if (!this.state.session) this.state.reviewDesktop = undefined
    this.listeners.forEach(listener => listener(this.state))
  }

  private token(): string | undefined {
    const value = this.ports.hash ? this.ports.hash() : window.location.hash
    const match = invitationHash.exec(value)
    return match?.[1]
  }

  // A home-screen app can have a separate cookie jar. Consume the invitation
  // here without navigating, storing its URL, or following an arbitrary QR code.
  pairFromLink(link: string, origin: string): boolean {
    if (this.destroyed || this.state.phase !== 'unauthenticated' || this.hasLatch() || link.length > 2048) return false
    let url: URL
    try { url = new URL(link.trim()) } catch { return false }
    if (url.origin !== origin || url.pathname !== '/companion/' || url.username || url.password || url.search) return false
    const token = invitationHash.exec(url.hash)?.[1]
    if (!token || this.pairedTokens.has(token)) return false
    this.ports.replaceURL?.()
    void this.pair(token)
    return true
  }

  private hasLatch(): boolean {
    if (this.memoryLatch) return true
    try { return this.ports.storage?.getItem(logoutLatch) === '1' } catch { return false }
  }
  private setLatch(value: boolean): boolean {
    this.memoryLatch = value
    if (!this.ports.storage) return false
    try {
      if (value) this.ports.storage.setItem(logoutLatch, '1')
      else this.ports.storage.removeItem(logoutLatch)
      return true
    } catch { return false }
  }

  // The cookie is shared by tabs. An offline logout in a sibling tab must
  // also stop this tab's reads, even before the server sees the request.
  observeLogout(event: Pick<StorageEvent, 'key' | 'newValue'>) {
    if (this.destroyed || event.key !== logoutLatch) return
    if (event.newValue === '1') {
      this.memoryLatch = true
      this.closeEvents()
      this.clearReconnect()
      this.ports.onClear?.()
      const generation = this.state.generation + 1
      this.api.setSession(undefined, generation)
      this.publish({ phase: 'logoutPending', session: undefined, connected: false, generation, message: 'Another tab started logout. Retry if it cannot finish.' })
    } else if (event.newValue === null && this.state.phase === 'logoutPending') {
      this.finishLogout(false)
    }
  }

  private visible() { return this.ports.isVisible?.() ?? (typeof document === 'undefined' || document.visibilityState === 'visible') }
  private clearReconnect() {
    if (this.reconnectTimer !== undefined) (this.ports.clearTimer || clearTimeout)(this.reconnectTimer)
    this.reconnectTimer = undefined
    this.reconnectAttempt = 0
  }
  private scheduleReconnect() {
    if (this.destroyed || this.hasLatch() || !this.visible() || this.reconnectTimer !== undefined) return
    const delay = [1_000, 2_000, 4_000, 8_000, 15_000][Math.min(this.reconnectAttempt++, 4)]
    this.reconnectTimer = (this.ports.setTimer || setTimeout)(() => {
      this.reconnectTimer = undefined
      void this.validateSession('reconnect')
    }, delay)
  }

  async bootstrap(): Promise<void> {
    if (this.destroyed) return
    const token = this.token()
    // This must be the first browser side effect: fragments are never sent but
    // should not survive in history, copied URLs, or error reporting.
    if ((this.ports.hash ? this.ports.hash() : window.location.hash) !== '') this.ports.replaceURL?.()
    if (this.hasLatch()) {
      this.publish({ phase: 'logoutPending', connected: false, message: token ? 'Finish the previous logout before pairing this phone.' : 'Logout is incomplete. Retry when Kubikles is reachable.' })
      if (token) await this.retryLogout().then(async ok => { if (ok) await this.pair(token) })
      return
    }
    if (token) return this.pair(token)
    if (this.pairing) return this.pairing
    await this.validateSession()
  }

  private async pair(token: string): Promise<void> {
    // A fresh link can arrive while an older exchange or session probe is still
    // settling. Finish it first so its response cannot overwrite the new attempt.
    while (this.pairing || this.probe) await (this.pairing || this.probe)
    if (this.pairedTokens.has(token) || this.destroyed || this.hasLatch()) return
    this.pairedTokens.add(token)
    const pairing = this.exchangeInvitation(token)
    this.pairing = pairing
    try { await pairing } finally { this.pairing = undefined }
  }

  private async exchangeInvitation(token: string): Promise<void> {
    this.clearReconnect()
    this.closeEvents()
    this.publish({ phase: 'pairing', connected: false, message: undefined })
    try {
      const session = await this.api.request<SessionInfo>('POST', '/companion/api/v1/pair', { body: { invitation: token } })
      this.authenticate(session, true)
    } catch (error) {
      if (error instanceof CompanionAPIError && error.status === 409 && error.code === 'already_paired') {
        await this.validateSession()
        return
      }
      // Pair responses can be lost after the server set the cookie. One probe
      // distinguishes that outcome without ever repeating the exchange POST.
      if (!(error instanceof CompanionAPIError) || error.status === 0 || error.status >= 500) {
        const restored = await this.validateSession()
        if (restored) return
      }
      if (this.hasLatch()) return
      const unavailable = error instanceof CompanionAPIError && error.status === 410
      this.publish({ phase: 'unauthenticated', gate: 'invitation', connected: false, message: unavailable ? 'This pairing link is unavailable. Create a fresh invitation in Kubikles.' : 'Pairing could not be completed. Check the link and try a fresh invitation.' })
    }
  }

  confirmDesktop(generation: number) {
    if (generation !== this.state.generation || this.state.phase !== 'authenticated' || !this.state.connected || this.hasLatch()) return
    this.publish({ reviewDesktop: false })
  }

  private authenticate(session: SessionInfo, reviewDesktop = false) {
    if (this.destroyed || this.hasLatch()) return
    const generation = this.state.generation + 1
    if (this.state.session) this.ports.onClear?.()
    this.api.setSession(session.csrfToken, generation)
    this.publish({ phase: 'authenticated', session: publicSession(session), generation, reviewDesktop, connected: true, message: undefined })
    this.openEvents(generation)
  }

  async validateSession(reason: 'check' | 'reconnect' | 'renew' = 'check'): Promise<boolean> {
    if (this.hasLatch()) return false
    if (this.probe) return this.probe
    const expected = this.state.generation
    // A voluntary cookie renewal should preserve the list, log reader and live
    // connection. A failed probe still closes the authenticated view.
    const renewing = reason === 'renew' && this.state.phase === 'authenticated'
    if (!renewing) this.publish({ phase: this.state.phase === 'authenticated' ? 'reconnecting' : this.state.phase, connected: false })
    this.probe = this.api.request<SessionInfo>('GET', '/companion/api/v1/session')
      .then(session => {
        if (!this.destroyed && !this.hasLatch() && expected === this.state.generation) {
          this.clearReconnect()
          const previous = this.state.session
          if (previous && previous.serverFingerprint !== session.serverFingerprint) {
            this.authenticate(session, true)
          } else if (previous?.id === session.id) {
            this.api.setSession(session.csrfToken, expected)
            this.publish({ phase: 'authenticated', session: publicSession(session), connected: true, message: undefined })
            if (!renewing || !this.events) this.openEvents(expected)
          } else this.authenticate(session)
        }
        return !this.destroyed && !this.hasLatch() && this.state.phase === 'authenticated' && this.state.connected
      })
      .catch(error => {
        if (error instanceof CompanionAPIError && error.status === 401) this.invalidate(expected, 'Your session has ended. Pair again from Kubikles.')
        else if (!this.destroyed && expected === this.state.generation) {
          if (reason === 'reconnect' || this.state.session) {
            this.closeEvents()
            this.publish({ phase: 'reconnecting', connected: false, message: 'Reconnecting to Kubikles…' })
            this.scheduleReconnect()
          } else this.publish({ phase: 'unauthenticated', gate: 'unreachable', connected: false, message: 'Companion is unavailable. Retry when Kubikles is reachable.' })
        }
        return false
      })
      .finally(() => { this.probe = undefined })
    return this.probe
  }

  private closeEvents() {
    const events = this.events
    this.events = undefined
    events?.close()
  }

  private openEvents(generation: number) {
    this.closeEvents()
    // A probe can finish after the phone locks or the tab goes into the background.
    if (this.hasLatch() || !this.visible()) return
    const events = this.ports.eventSource?.()
    if (!events) return
    this.events = events
    events.onerror = () => {
      if (events !== this.events) return
      this.closeEvents()
      if (!this.destroyed && generation === this.state.generation) {
        this.publish({ phase: 'reconnecting', connected: false, message: 'Reconnecting to Kubikles…' })
        void this.validateSession('reconnect')
      }
    }
    events.onmessage = event => {
      if (events !== this.events || generation !== this.state.generation) return
      if (event.data === 'session-ended') this.invalidate(generation, 'Your session has ended. Pair again from Kubikles.')
    }
  }

  async resume(): Promise<boolean> {
    this.closeEvents()
    if (this.hasLatch()) return false
    if (this.pairing) {
      await this.pairing
      return this.state.phase === 'authenticated' && this.state.connected
    }
    return this.validateSession('reconnect')
  }

  suspend() {
    if (this.state.phase !== 'authenticated' && this.state.phase !== 'reconnecting') return
    this.closeEvents()
    this.clearReconnect()
    this.publish({ phase: 'reconnecting', connected: false, message: 'Companion is paused. Reconnect to continue.' })
  }

  async logout(): Promise<void> {
    const previous = this.state.generation
    const persisted = this.setLatch(true)
    this.closeEvents()
    this.clearReconnect()
    this.ports.onClear?.()
    this.publish({ phase: 'logoutPending', session: undefined, connected: false, message: persisted ? 'Ending this session…' : 'Visible data was cleared. Keep this page open until logout succeeds.' })
    try {
      await this.api.request<void>('POST', '/companion/api/v1/logout', { body: {} })
      this.finishLogout()
    } catch (error) {
      if (error instanceof CompanionAPIError && error.status === 401) this.finishLogout()
      else if (previous === this.state.generation) this.publish({ phase: 'logoutPending', connected: false, message: persisted ? 'Logout is incomplete because Kubikles could not be reached. Retry before pairing again.' : 'Visible data was cleared, but this browser could not save the incomplete-logout warning. Keep this page open and retry before pairing again.' })
    }
  }

  async retryLogout(): Promise<boolean> {
    if (!this.hasLatch()) return true
    if (!this.logoutRetry) this.logoutRetry = this.recoverLogout().finally(() => { this.logoutRetry = undefined })
    return this.logoutRetry
  }

  private async recoverLogout(): Promise<boolean> {
    try {
      const session = await this.api.request<SessionInfo>('GET', '/companion/api/v1/session')
      this.api.setSession(session.csrfToken, this.state.generation)
      await this.api.request<void>('POST', '/companion/api/v1/logout', { body: {} })
      this.finishLogout()
      return true
    } catch (error) {
      if (error instanceof CompanionAPIError && error.status === 401) { this.finishLogout(); return true }
      this.publish({ phase: 'logoutPending', connected: false, message: 'Logout is still incomplete. Kubikles must be reachable to finish it.' })
      return false
    }
  }

  private finishLogout(clearStorage = true) {
    this.clearReconnect()
    if (clearStorage) this.setLatch(false)
    else this.memoryLatch = false
    this.api.setSession(undefined, this.state.generation + 1)
    this.publish({ phase: 'unauthenticated', gate: 'signedOut', session: undefined, generation: this.state.generation + 1, connected: false, message: 'You are logged out. Pair again from Kubikles.' })
  }

  private invalidate(generation: number, message: string) {
    if (generation !== this.state.generation) return
    this.closeEvents()
    this.clearReconnect()
    if (this.hasLatch()) {
      this.finishLogout()
      return
    }
    // A phone opening the public HTTPS check has no cookie yet. This is
    // expected. A later 401 from an authenticated session still reports a loss.
    const { phase, gate } = this.state
    if (phase === 'unauthenticated' && gate && gate !== 'unreachable') return
    const ready = phase === 'booting' || gate === 'unreachable'
    this.ports.onClear?.()
    this.api.setSession(undefined, generation + 1)
    this.publish({
      phase: 'unauthenticated', gate: ready ? 'ready' : 'ended',
      session: undefined, generation: generation + 1, connected: false,
      message: ready ? 'Your phone can reach Kubikles.' : message,
    })
  }

  dispose() { this.destroyed = true; this.closeEvents(); this.clearReconnect(); this.listeners.clear() }
}

import { afterEach, describe, expect, it, vi } from 'vitest'
import { CompanionAPI } from './api'
import { SessionController } from './sessionController'

const session = { id: 's', label: 'phone', browser: 'test', pairedAt: '', lastSeen: '', initialContext: 'ctx', csrfToken: 'csrf' }
const response = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status, headers: { 'Content-Type': 'application/json' } })
const error = (code: string, message: string, status: number) => new Response(JSON.stringify({ error: { code, message, retryable: false } }), { status, headers: { 'Content-Type': 'application/json' } })

describe('companion session lifecycle', () => {
  afterEach(() => vi.useRealTimers())
  it('requires confirmation after a pairing and a desktop fingerprint change, including across resume', async () => {
    let hash = '#pair=abcdefghijklmnop'
    let fingerprint = '1'.repeat(64)
    const api = new CompanionAPI(async () => response({ ...session, serverFingerprint: fingerprint }))
    const controller = new SessionController({ api, hash: () => hash, replaceURL: () => { hash = '' } })
    await controller.bootstrap()
    const first = controller.snapshot().generation
    expect(controller.snapshot().reviewDesktop).toBe(true)
    controller.suspend()
    await controller.resume()
    expect(controller.snapshot().reviewDesktop).toBe(true)
    controller.confirmDesktop(first)
    expect(controller.snapshot().reviewDesktop).toBe(false)
    fingerprint = '2'.repeat(64)
    await controller.validateSession()
    controller.confirmDesktop(first)
    expect(controller.snapshot().reviewDesktop).toBe(true)
    expect(controller.snapshot().session).not.toHaveProperty('csrfToken')
    controller.confirmDesktop(controller.snapshot().generation)
    expect(controller.snapshot().reviewDesktop).toBe(false)
    controller.dispose()
  })

  it('clears other tabs when an offline logout starts and finishes in one tab', async () => {
    const storage = new MapStorage()
    const key = 'kubikles.companion.logoutPending'
    const fetcher = vi.fn(async () => response(session))
    const onClear = vi.fn()
    const controller = new SessionController({ api: new CompanionAPI(fetcher), hash: () => '', onClear, storage })
    await controller.bootstrap()
    storage.setItem(key, '1')
    controller.observeLogout({ key, newValue: '1' })
    expect(controller.snapshot()).toMatchObject({ phase: 'logoutPending', connected: false, session: undefined })
    expect(onClear).toHaveBeenCalledOnce()
    expect(await controller.resume()).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(1)
    storage.removeItem(key)
    controller.observeLogout({ key, newValue: null })
    expect(controller.snapshot()).toMatchObject({ gate: 'signedOut', phase: 'unauthenticated' })
    expect(await controller.retryLogout()).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('keeps the first HTTPS visit ready on repeated checks and pairs once from the new fragment', async () => {
    let hash = ''
    const requests: string[] = []
    const api = new CompanionAPI(async (input, init) => {
      requests.push(init!.method + ' ' + input)
      return String(input).endsWith('/pair') ? response(session) : error('unauthenticated', 'no cookie', 401)
    })
    const controller = new SessionController({ api, hash: () => hash, replaceURL: () => { hash = '' }, storage: new MapStorage() })
    await controller.bootstrap()
    const initial = controller.snapshot()
    expect(initial).toMatchObject({ phase: 'unauthenticated', gate: 'ready', connected: false })
    await controller.resume()
    expect(controller.snapshot()).toEqual(initial)
    hash = '#pair=abcdefghijklmnop'
    await controller.bootstrap()
    expect(controller.snapshot()).toMatchObject({ phase: 'authenticated', connected: true, session: { id: session.id } })
    expect(controller.snapshot().gate).toBeUndefined()
    expect(requests.filter(request => request.startsWith('POST'))).toEqual(['POST /companion/api/v1/pair'])
    expect(hash).toBe('')
    await controller.resume()
    expect(controller.snapshot()).toMatchObject({ phase: 'unauthenticated', gate: 'ended', connected: false })
    await controller.resume()
    expect(controller.snapshot().gate).toBe('ended')
  })

  it('clears the old view if another tab has paired a different session', async () => {
    let id = 'first'
    const clear = vi.fn()
    const api = new CompanionAPI(async () => response({ ...session, id }))
    const controller = new SessionController({ api, hash: () => '', storage: new MapStorage(), onClear: clear })
    await controller.bootstrap()
    const generation = controller.snapshot().generation
    await controller.resume()
    expect(clear).not.toHaveBeenCalled()
    id = 'second'
    await controller.resume()
    expect(clear).toHaveBeenCalledTimes(1)
    expect(controller.snapshot()).toMatchObject({ phase: 'authenticated', generation: generation + 1, session: { id } })
  })
  it('removes a pairing fragment before its only exchange request', async () => {
    const sequence: string[] = []
    const api = new CompanionAPI(async input => { sequence.push(`fetch:${input}`); return response(session) })
    const controller = new SessionController({ api, hash: () => '#pair=abcdefghijklmnop', replaceURL: () => sequence.push('replace'), storage: new MapStorage() })
    await controller.bootstrap()
    expect(sequence).toEqual(['replace', 'fetch:/companion/api/v1/pair'])
    expect(controller.snapshot().phase).toBe('authenticated')
    expect(controller.snapshot().session).not.toHaveProperty('csrfToken')
  })
  it('shows fresh-link guidance for an unavailable invitation and does not retry its POST', async () => {
    let count = 0
    const api = new CompanionAPI(async () => { count++; return error('invitation_unavailable', 'no', 410) })
    const controller = new SessionController({ api, hash: () => '#pair=abcdefghijklmnop', replaceURL: () => {}, storage: new MapStorage() })
    await controller.bootstrap(); await controller.bootstrap()
    expect(count).toBe(1)
    expect(controller.snapshot().message).toContain('fresh invitation')
  })
  it('accepts a fresh invitation after a failed pairing without exchanging either token twice', async () => {
    const expired = 'expired_invitation_1234'
    const fresh = 'fresh_invitation_5678'
    let hash = `#pair=${expired}`
    const invitations: string[] = []
    const api = new CompanionAPI(async (input, init) => {
      expect(String(input)).toBe('/companion/api/v1/pair')
      expect(hash).toBe('')
      const { invitation } = JSON.parse(String(init?.body))
      invitations.push(invitation)
      return invitation === expired ? error('invitation_unavailable', 'expired', 410) : response(session)
    })
    const controller = new SessionController({ api, hash: () => hash, replaceURL: () => { hash = '' }, storage: new MapStorage() })
    await controller.bootstrap()
    expect(controller.snapshot().phase).toBe('unauthenticated')

    hash = `#pair=${fresh}`
    await controller.bootstrap()
    expect(controller.snapshot()).toMatchObject({ phase: 'authenticated', connected: true })
    for (const token of [fresh, expired]) {
      hash = `#pair=${token}`
      await controller.bootstrap()
    }
    expect(invitations).toEqual([expired, fresh])
    expect(controller.snapshot().phase).toBe('authenticated')
    controller.dispose()
  })
  it('queues a fresh invitation behind an unfinished exchange and coalesces duplicate attempts', async () => {
    const expired = 'expired_invitation_1234'
    const fresh = 'fresh_invitation_5678'
    let hash = `#pair=${expired}`
    let finishExpired!: (result: Response) => void
    const pending = new Promise<Response>(resolve => { finishExpired = resolve })
    const invitations: string[] = []
    const api = new CompanionAPI(async (_input, init) => {
      const { invitation } = JSON.parse(String(init?.body))
      invitations.push(invitation)
      return invitation === expired ? pending : response(session)
    })
    const controller = new SessionController({ api, hash: () => hash, replaceURL: () => { hash = '' }, storage: new MapStorage() })
    const first = controller.bootstrap()
    hash = `#pair=${fresh}`
    const second = controller.bootstrap()
    hash = `#pair=${fresh}`
    const duplicate = controller.bootstrap()
    expect(hash).toBe('')
    expect(invitations).toEqual([expired])
    finishExpired(error('invitation_unavailable', 'expired', 410))
    await Promise.all([first, second, duplicate])
    expect(invitations).toEqual([expired, fresh])
    expect(controller.snapshot()).toMatchObject({ phase: 'authenticated', connected: true })
    controller.dispose()
  })
  it('waits for pairing before handling a clean URL bootstrap or page resume', async () => {
    let hash = '#pair=abcdefghijklmnop'
    let finishPair!: (result: Response) => void
    const pending = new Promise<Response>(resolve => { finishPair = resolve })
    const calls: string[] = []
    const api = new CompanionAPI(async input => { calls.push(String(input)); return pending })
    const controller = new SessionController({ api, hash: () => hash, replaceURL: () => { hash = '' }, storage: new MapStorage() })
    const pairing = controller.bootstrap()
    const bootstrap = controller.bootstrap()
    const resume = controller.resume()
    expect(calls).toEqual(['/companion/api/v1/pair'])
    finishPair(response(session))
    await Promise.all([pairing, bootstrap])
    expect(await resume).toBe(true)
    expect(controller.snapshot()).toMatchObject({ phase: 'authenticated', connected: true })
    controller.dispose()
  })
  it('recovers a lost exchange response or an already-paired response with one session probe', async () => {
    for (const pairResult of [Promise.reject(new TypeError('lost')), error('already_paired', 'existing', 409)]) {
      const calls: string[] = []
      const api = new CompanionAPI(async input => {
        calls.push(String(input))
        if (String(input).endsWith('/pair')) return pairResult
        return response(session)
      })
      const controller = new SessionController({ api, hash: () => '#pair=abcdefghijklmnop', replaceURL: () => {}, storage: new MapStorage() })
      await controller.bootstrap()
      expect(controller.snapshot().phase).toBe('authenticated')
      expect(calls).toEqual(['/companion/api/v1/pair', '/companion/api/v1/session'])
    }
  })
  it('leaves a recoverable gate when the lost-response session probe fails', async () => {
    const calls: string[] = []
    const api = new CompanionAPI(async input => {
      calls.push(String(input))
      return String(input).endsWith('/pair') ? Promise.reject(new TypeError('lost')) : error('unavailable', 'down', 503)
    })
    const controller = new SessionController({ api, hash: () => '#pair=abcdefghijklmnop', replaceURL: () => {}, storage: new MapStorage() })
    await controller.bootstrap()
    expect(calls).toEqual(['/companion/api/v1/pair', '/companion/api/v1/session'])
    expect(controller.snapshot()).toMatchObject({ phase: 'unauthenticated', connected: false })
    expect(controller.snapshot().message).toContain('fresh invitation')
  })
  it('probes a clean reload without exchanging an invitation', async () => {
    const calls: string[] = []
    const api = new CompanionAPI(async input => { calls.push(String(input)); return response(session) })
    const controller = new SessionController({ api, hash: () => '', replaceURL: () => { throw new Error('clean URLs are not rewritten') }, storage: new MapStorage() })
    await controller.bootstrap()
    expect(calls).toEqual(['/companion/api/v1/session'])
    expect(controller.snapshot().phase).toBe('authenticated')
  })
  it('coalesces resumes, closes failed events, and probes before opening a replacement event stream', async () => {
    const first = new TestEvents(); const second = new TestEvents(); const third = new TestEvents()
    const events = [first, second, third]
    let probes = 0
    const api = new CompanionAPI(async input => { if (String(input).endsWith('/session')) probes++; return response(session) })
    const controller = new SessionController({ api, hash: () => '', storage: new MapStorage(), eventSource: () => events.shift()! })
    await controller.bootstrap()
    await Promise.all([controller.resume(), controller.resume()])
    expect(probes).toBe(2)
    expect(first.closed).toBe(true)
    const active = second
    active.onerror?.(new Event('error'))
    await Promise.resolve(); await Promise.resolve()
    expect(probes).toBe(3)
    expect(active.closed).toBe(true)
  })
  it('does not announce a live tab after a late probe or a closed stream error', async () => {
    const first = new TestEvents()
    const open = vi.fn(() => first)
    let visible = true
    const fetcher = vi.fn(async () => response(session))
    const controller = new SessionController({ api: new CompanionAPI(fetcher), hash: () => '', eventSource: open, isVisible: () => visible })
    await controller.bootstrap()
    const pending = controller.resume()
    visible = false
    controller.suspend()
    await pending
    expect(first.closed).toBe(true)
    expect(open).toHaveBeenCalledOnce()
    first.onerror?.(new Event('error'))
    expect(fetcher).toHaveBeenCalledTimes(2)
    visible = true
    await controller.resume()
    expect(open).toHaveBeenCalledTimes(2)
    controller.dispose()
  })
  it('stops streams and scheduled reconnects while hidden', async () => {
    vi.useFakeTimers()
    const first = new TestEvents()
    const events = [first]
    let visible = true
    let calls = 0
    const api = new CompanionAPI(async input => {
      calls++
      if (String(input).endsWith('/session') && calls > 1) throw new TypeError('offline')
      return response(session)
    })
    const controller = new SessionController({ api, hash: () => '', storage: new MapStorage(), eventSource: () => events.shift()!, isVisible: () => visible })
    await controller.bootstrap()
    await controller.resume()
    expect(controller.snapshot().phase).toBe('reconnecting')
    visible = false
    controller.suspend()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(calls).toBe(2)
    expect(first.closed).toBe(true)
  })
  it('uses capped visible-only reconnect delays and never retries a POST', async () => {
    vi.useFakeTimers()
    let sessions = 0
    let pairs = 0
    const api = new CompanionAPI(async input => {
      if (String(input).endsWith('/pair')) { pairs++; throw new TypeError('offline') }
      sessions++
      if (sessions === 1) return response(session)
      throw new TypeError('offline')
    })
    const controller = new SessionController({ api, hash: () => '', storage: new MapStorage(), isVisible: () => true })
    await controller.bootstrap()
    await controller.resume()
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.advanceTimersByTimeAsync(4_000)
    await vi.advanceTimersByTimeAsync(8_000)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(sessions).toBe(7)
    expect(pairs).toBe(0)
  })
  it('globally clears a current-session 401 while keeping resource 403 as a resource error', async () => {
    let clear = 0
    const api = new CompanionAPI(async input => String(input).endsWith('/session') ? response(session) : error('cluster_forbidden', 'denied', 403))
    const controller = new SessionController({ api, hash: () => '', storage: new MapStorage(), onClear: () => clear++ })
    await controller.bootstrap()
    await expect(api.request('GET', '/companion/api/v1/resources')).rejects.toMatchObject({ status: 403 })
    expect(controller.snapshot().phase).toBe('authenticated')
    const expired = new CompanionAPI(async () => error('unauthenticated', 'ended', 401))
    const ended = new SessionController({ api: expired, hash: () => '', storage: new MapStorage(), onClear: () => clear++ })
    await ended.bootstrap()
    expect(ended.snapshot().phase).toBe('unauthenticated')
    expect(clear).toBe(1)
  })
  it('latches incomplete logout and makes a reload gate resource-free until retry', async () => {
    const storage = new MapStorage()
    const api = new CompanionAPI(async input => String(input).endsWith('/logout') ? Promise.reject(new TypeError('offline')) : response(session))
    const controller = new SessionController({ api, hash: () => '', replaceURL: () => {}, storage })
    await controller.bootstrap(); await controller.logout()
    expect(storage.getItem('kubikles.companion.logoutPending')).toBe('1')
    const reload = new SessionController({ api: new CompanionAPI(async () => { throw new Error('should not fetch') }), hash: () => '', replaceURL: () => {}, storage })
    await reload.bootstrap()
    expect(reload.snapshot().phase).toBe('logoutPending')
  })
  it('retries a latched logout by probing CSRF and posting once, accepting 204 or 401 as ended', async () => {
    for (const logoutResult of [new Response(null, { status: 204 }), error('unauthenticated', 'gone', 401)]) {
      const storage = new MapStorage(); storage.setItem('kubikles.companion.logoutPending', '1')
      const calls: string[] = []
      const api = new CompanionAPI(async input => { calls.push(String(input)); return String(input).endsWith('/session') ? response(session) : logoutResult })
      const controller = new SessionController({ api, hash: () => '', storage })
      await controller.retryLogout()
      expect(calls).toEqual(['/companion/api/v1/session', '/companion/api/v1/logout'])
      expect(storage.getItem('kubikles.companion.logoutPending')).toBeNull()
      expect(controller.snapshot().phase).toBe('unauthenticated')
    }
  })
  it('keeps incomplete logout latched for 403 or network failures', async () => {
    for (const result of [error('forbidden', 'no', 403), Promise.reject(new TypeError('offline'))]) {
      const storage = new MapStorage(); storage.setItem('kubikles.companion.logoutPending', '1')
      const api = new CompanionAPI(async input => String(input).endsWith('/session') ? response(session) : result)
      const controller = new SessionController({ api, hash: () => '', storage })
      await controller.retryLogout()
      expect(storage.getItem('kubikles.companion.logoutPending')).toBe('1')
      expect(controller.snapshot().phase).toBe('logoutPending')
    }
  })
  it('finishes a latched logout before accepting a fresh pairing and reports storage limits truthfully', async () => {
    const storage = new MapStorage(); storage.setItem('kubikles.companion.logoutPending', '1')
    const calls: string[] = []
    const api = new CompanionAPI(async input => { calls.push(String(input)); return response(session) })
    const controller = new SessionController({ api, hash: () => '#pair=abcdefghijklmnop', replaceURL: () => {}, storage })
    await controller.bootstrap()
    expect(calls).toEqual(['/companion/api/v1/session', '/companion/api/v1/logout', '/companion/api/v1/pair'])
    const limited = new SessionController({ api: new CompanionAPI(async input => String(input).endsWith('/session') ? response(session) : Promise.reject(new TypeError('offline'))), hash: () => '', storage: new ThrowingStorage() })
    await limited.bootstrap(); await limited.logout()
    expect(limited.snapshot()).toMatchObject({ phase: 'logoutPending', connected: false })
    expect(limited.snapshot().message).toContain('Keep this page open')
  })
  it('shares logout recovery when a fresh invitation is delivered twice before logout finishes', async () => {
    const storage = new MapStorage(); storage.setItem('kubikles.companion.logoutPending', '1')
    let hash = '#pair=abcdefghijklmnop'
    let finishLogout!: (result: Response) => void
    const pending = new Promise<Response>(resolve => { finishLogout = resolve })
    const calls: string[] = []
    const api = new CompanionAPI(async input => {
      calls.push(String(input))
      return String(input).endsWith('/logout') ? pending : response(session)
    })
    const controller = new SessionController({ api, hash: () => hash, replaceURL: () => { hash = '' }, storage })
    const first = controller.bootstrap()
    hash = '#pair=abcdefghijklmnop'
    const duplicate = controller.bootstrap()
    await vi.waitFor(() => expect(calls).toContain('/companion/api/v1/logout'))
    expect(calls).toEqual(['/companion/api/v1/session', '/companion/api/v1/logout'])
    finishLogout(new Response(null, { status: 204 }))
    await Promise.all([first, duplicate])
    expect(calls).toEqual(['/companion/api/v1/session', '/companion/api/v1/logout', '/companion/api/v1/pair'])
    expect(controller.snapshot()).toMatchObject({ phase: 'authenticated', connected: true })
    expect(storage.getItem('kubikles.companion.logoutPending')).toBeNull()
    controller.dispose()
  })
  it('keeps a storage-failed logout closed to resume and fresh pairing until server logout succeeds', async () => {
    let hash = ''
    const calls: string[] = []
    const api = new CompanionAPI(async input => {
      const path = String(input)
      calls.push(path)
      if (path.endsWith('/logout')) throw new TypeError('offline')
      return response(session)
    })
    const controller = new SessionController({ api, hash: () => hash, replaceURL: () => {}, storage: new ThrowingStorage() })
    await controller.bootstrap()
    await controller.logout()
    hash = '#pair=abcdefghijklmnop'
    await controller.resume()
    await controller.bootstrap()
    expect(calls).toEqual([
      '/companion/api/v1/session',
      '/companion/api/v1/logout',
      '/companion/api/v1/session',
      '/companion/api/v1/logout',
    ])
    expect(controller.snapshot()).toMatchObject({ phase: 'logoutPending', connected: false })
  })
})

class MapStorage {
  private values = new Map<string, string>()
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { this.values.set(key, value) }
  removeItem(key: string) { this.values.delete(key) }
}

class ThrowingStorage extends MapStorage {
  override setItem() { throw new Error('blocked') }
}

class TestEvents {
  closed = false
  onerror: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  close() { this.closed = true }
}

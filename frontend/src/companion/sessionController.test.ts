import { afterEach, describe, expect, it, vi } from 'vitest'
import { CompanionAPI } from './api'
import { SessionController } from './sessionController'

const session = { id: 's', label: 'phone', browser: 'test', pairedAt: '', lastSeen: '', initialContext: 'ctx', csrfToken: 'csrf' }
const response = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status, headers: { 'Content-Type': 'application/json' } })
const error = (code: string, message: string, status: number) => new Response(JSON.stringify({ error: { code, message, retryable: false } }), { status, headers: { 'Content-Type': 'application/json' } })

describe('companion session lifecycle', () => {
  afterEach(() => vi.useRealTimers())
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

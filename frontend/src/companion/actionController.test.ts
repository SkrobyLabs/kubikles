import { describe, expect, it, vi } from 'vitest'
import { ActionController } from './actionController'
import { CompanionAPI } from './api'
import { ScopeManager } from './navigation'

const identity = { context: 'ctx', group: '', version: 'v1', resource: 'pods', namespace: 'ns', name: 'pod', uid: 'uid', resourceVersion: '1' }
const preview = { identity, category: 'killable' as const, action: 'Kill' as const, allowed: true, previewToken: 'token', expiresAt: '2030-01-01T00:00:00Z' }
const response = (data: unknown, status = 200) => new Response(JSON.stringify(status < 300 ? { data } : { error: data }), { status, headers: { 'Content-Type': 'application/json' } })

describe('companion action controller', () => {
  it('rejects an identity or resource-version mismatch before confirmation', async () => {
    const api = new CompanionAPI(async () => response({ ...preview, identity: { ...identity, resourceVersion: '2' } }))
    const controller = new ActionController(api, { now: () => 0 })
    controller.open(new ScopeManager().replace(1, identity))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('unavailable'))
    expect(controller.snapshot().message).toContain('changed')
  })

  it('cancels without a POST and synchronously suppresses double confirmation', async () => {
    let resolvePost!: (response: Response) => void
    const requests: RequestInit[] = []
    const api = new CompanionAPI(async (_input, init) => {
      requests.push(init!)
      if (init?.method === 'POST') return new Promise<Response>(resolve => { resolvePost = resolve })
      return response(preview)
    })
    const scope = new ScopeManager().replace(1, identity)
    const controller = new ActionController(api, { now: () => 0, requestID: () => '00000000-0000-4000-8000-000000000000' })
    controller.open(scope)
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    controller.ask(); controller.cancel()
    expect(requests.filter(request => request.method === 'POST')).toHaveLength(0)
    controller.open(scope)
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    controller.ask(); void controller.confirm(); void controller.confirm()
    expect(requests.filter(request => request.method === 'POST')).toHaveLength(1)
    resolvePost(response({ outcome: 'accepted', identity }))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('terminal'))
    expect(controller.snapshot().message).toContain('accepted')
  })

  it('keeps old responses from mutating a replacement scope and refreshes terminal outcomes', async () => {
    let resolvePreview!: (response: Response) => void
    const refreshed = vi.fn()
    const api = new CompanionAPI(() => new Promise<Response>(resolve => { resolvePreview = resolve }))
    const scopes = new ScopeManager()
    const controller = new ActionController(api, { now: () => 0, onRefresh: refreshed })
    const first = scopes.replace(1, identity)
    controller.open(first)
    const second = scopes.replace(2, { ...identity, uid: 'new', resourceVersion: '2' })
    controller.open(second)
    resolvePreview(response(preview))
    await Promise.resolve()
    expect(controller.snapshot().phase).not.toBe('ready')
    expect(refreshed).not.toHaveBeenCalled()
  })

  it('records an unknown outcome before a hidden submitting view aborts', async () => {
    let resolvePost!: (value: Response) => void
    const uncertain = vi.fn()
    const api = new CompanionAPI(async (_input, init) => init?.method === 'POST' ? new Promise<Response>(resolve => { resolvePost = resolve }) : response(preview))
    const scopes = new ScopeManager()
    const controller = new ActionController(api, { now: () => 0, onUncertain: uncertain })
    controller.open(scopes.replace(1, identity))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    controller.ask(); void controller.confirm()
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('submitting'))
    scopes.invalidate()
    expect(uncertain).toHaveBeenCalledTimes(1)
    resolvePost(response({ outcome: 'accepted', identity }))
    await Promise.resolve()
    expect(controller.snapshot().phase).toBe('submitting')
  })
})

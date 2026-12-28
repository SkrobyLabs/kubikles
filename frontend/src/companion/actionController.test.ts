import { describe, expect, it, vi } from 'vitest'
import { ActionController } from './actionController'
import { CompanionAPI } from './api'
import { ScopeManager } from './navigation'
import { actionNoticeMatches, actionUncertaintyNotice } from './CompanionApp'

const identity = { context: 'ctx', group: '', version: 'v1', resource: 'pods', namespace: 'ns', name: 'pod', uid: 'uid', resourceVersion: '1' }
const preview = { identity, category: 'killable' as const, action: 'Kill' as const, allowed: true, previewToken: 'token', expiresAt: '2030-01-01T00:00:00Z' }
const response = (data: unknown, status = 200) => new Response(JSON.stringify(status < 300 ? { data } : { error: data }), { status, headers: { 'Content-Type': 'application/json' } })

describe('companion action controller', () => {
  it('leaves Cancel usable and tells the user how to recover when an idle preview expires', async () => {
    let now = 0
    const api = new CompanionAPI(async () => response(preview))
    const controller = new ActionController(api, { now: () => now })
    controller.open(new ScopeManager().replace(1, identity))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    controller.ask()
    controller.cancel()
    expect(controller.snapshot().phase).toBe('ready')
    now = Date.parse(preview.expiresAt) + 1
    controller.ask()
    expect(controller.snapshot()).toMatchObject({ phase: 'unavailable', message: expect.stringContaining('Refresh details') })
    expect(controller.snapshot().preview).toBeUndefined()
  })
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
    await controller.ask(); void controller.confirm(); void controller.confirm()
    expect(controller.snapshot().phase).toBe('submitting')
    expect(requests.filter(request => request.method === 'POST')).toHaveLength(1)
    resolvePost(response({ outcome: 'accepted', identity }))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('terminal'))
    expect(controller.snapshot().message).toContain('accepted')
  })

  it('never arms a failed recheck or submits the original preview during a pending recheck', async () => {
    for (const changed of [
      { ...preview, allowed: false, reason: 'Pod is terminating.' },
      { ...preview, identity: { ...identity, resourceVersion: '2' } },
      { ...preview, owner: { kind: 'Deployment', name: 'web', uid: 'new-owner' } },
      { ...preview, expiresAt: '1970-01-01T00:00:00Z' },
    ]) {
      let finish!: (value: Response) => void
      const api = vi.fn().mockResolvedValueOnce(response(preview))
        .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
      const controller = new ActionController(new CompanionAPI(api), { now: () => 0 })
      controller.open(new ScopeManager().replace(1, identity))
      await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
      const pending = controller.ask()
      expect(controller.snapshot()).toMatchObject({ phase: 'confirming', checking: true, verified: false })
      await controller.confirm()
      finish(response(changed))
      await pending
      expect(controller.snapshot()).toMatchObject({ phase: 'confirming', checking: false, verified: false })
      expect(controller.snapshot().message).toBeTruthy()
      await controller.confirm()
      expect(api).toHaveBeenCalledTimes(2)
    }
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
    await controller.ask(); void controller.confirm()
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('submitting'))
    scopes.invalidate()
    expect(uncertain).toHaveBeenCalledTimes(1)
    resolvePost(response({ outcome: 'accepted', identity }))
    await Promise.resolve()
    expect(controller.snapshot().phase).toBe('submitting')
  })

  it('disables expired and unavailable previews before confirmation', async () => {
    for (const previewResponse of [
      { ...preview, expiresAt: '1970-01-01T00:00:00Z' },
      { ...preview, allowed: false, previewToken: '', expiresAt: '', reason: 'Daemon-managed pods cannot be evicted.' },
    ]) {
      const requests: RequestInit[] = []
      const api = new CompanionAPI(async (_input, init) => { requests.push(init!); return response(previewResponse) })
      const controller = new ActionController(api, { now: () => 0 })
      controller.open(new ScopeManager().replace(1, identity))
      await vi.waitFor(() => expect(controller.snapshot().phase).toBe('unavailable'))
      await controller.ask(); await controller.confirm()
      expect(requests.filter(request => request.method === 'POST')).toHaveLength(0)
    }
  })

  it('marks an unverified successful response uncertain without submitting again', async () => {
    const uncertain = vi.fn()
    const post = vi.fn(async () => response({ outcome: 'accepted', identity: { ...identity, uid: 'other' } }))
    const api = new CompanionAPI(async (_input, init) => init?.method === 'POST' ? post() : response(preview))
    const controller = new ActionController(api, { now: () => 0, onUncertain: uncertain })
    controller.open(new ScopeManager().replace(1, identity))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    await controller.ask()
    await controller.confirm()
    await controller.confirm()
    expect(uncertain).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledTimes(1)
  })
  it('refreshes a completed terminal outcome once without replaying its POST', async () => {
    const refreshed = vi.fn()
    const requests: RequestInit[] = []
    const api = new CompanionAPI(async (_input, init) => { requests.push(init!); return init?.method === 'POST' ? response({ outcome: 'accepted', identity }) : response(preview) })
    const controller = new ActionController(api, { now: () => 0, onRefresh: refreshed, requestID: () => '00000000-0000-4000-8000-000000000005' })
    controller.open(new ScopeManager().replace(1, identity))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    await controller.ask(); await controller.confirm(); await controller.confirm()
    expect(controller.snapshot().phase).toBe('terminal')
    expect(refreshed).toHaveBeenCalledTimes(1)
    expect(requests.filter(request => request.method === 'POST')).toHaveLength(1)
  })

  it('keeps a hidden submitted uncertainty visible on the same application entry after resume', async () => {
    let resolvePost!: (value: Response) => void
    let notice: ReturnType<typeof actionUncertaintyNotice> | undefined
    const scopes = new ScopeManager()
    const scope = scopes.replace(3, identity)
    const api = new CompanionAPI(async (_input, init) => init?.method === 'POST' ? new Promise<Response>(resolve => { resolvePost = resolve }) : response(preview))
    const controller = new ActionController(api, { now: () => 0, onUncertain: () => { notice = actionUncertaintyNotice(scope.sessionGeneration, scope.identity) } })
    controller.open(scope)
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    await controller.ask(); void controller.confirm()
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('submitting'))
    scopes.invalidate()
    expect(actionNoticeMatches(notice, 3, { ...identity, resourceVersion: '2' })).toBe(true)
    resolvePost(response({ outcome: 'accepted', identity }))
    await Promise.resolve()
    expect(controller.snapshot().phase).toBe('submitting')
  })
})

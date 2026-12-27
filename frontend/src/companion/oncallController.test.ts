import { describe, expect, it, vi } from 'vitest'
import { CompanionAPI } from './api'
import { OncallController } from './oncallController'
import { ScopeManager } from './navigation'

const identity = { context: 'ctx', group: 'apps', version: 'v1', resource: 'deployments', namespace: 'ns', name: 'web', uid: 'deployment-uid', resourceVersion: '7' }
const target = { identity, kind: 'Deployment', pending: false }
const catalog = { identity, actions: [{ id: 'workload.scale', label: 'Scale', description: 'Change requested replicas.', modes: [{ id: 'single', label: 'One target', selectTarget: false }], requiresReplicas: true, currentReplicas: 2 }] }
const preview = { identity, actionId: 'workload.scale', mode: 'single', label: 'Scale', summary: 'Scale this workload.', allowed: true, previewToken: 'preview', expiresAt: '2030-01-01T00:00:00Z', targets: [target], requiresSelection: false, currentReplicas: 2, requestedReplicas: 0 }
const outcome = { requestId: '00000000-0000-4000-8000-000000000001', outcome: 'accepted' as const, identity, target, actionId: 'workload.scale', label: 'Scale', message: 'The update was accepted.', checkedAt: '2026-01-01T00:00:00Z', generation: 8 }
const response = (data: unknown) => new Response(JSON.stringify({ data }), { headers: { 'Content-Type': 'application/json' } })

describe('on-call action controller', () => {
  it('keeps the form editable after an invalid replica count and waits for a valid preview request', async () => {
    const posts: string[] = []
    const controller = new OncallController(new CompanionAPI(async (input, init) => {
      if (init?.method === 'POST') posts.push(String(input))
      return String(input).includes('/resource-actions?') ? response(catalog) : response(preview)
    }), { now: () => 0 })
    controller.open(new ScopeManager().replace(1, identity))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    for (const value of [undefined, -1, 0.1, 2147483648]) {
      controller.setReplicas(value)
      await controller.prepare()
      expect(controller.snapshot()).toMatchObject({ phase: 'ready', message: expect.stringContaining('whole replica count') })
    }
    expect(posts).toEqual([])
    controller.setReplicas(0)
    expect(controller.snapshot().message).toBeUndefined()
    await controller.prepare()
    expect(controller.snapshot().phase).toBe('confirming')
    expect(posts).toEqual(['/companion/api/v1/resource-actions/preview'])
  })
  it('uses only the catalog action, confirms one exact preview, and blocks duplicate dispatch', async () => {
    const requests: { input: string; init?: RequestInit }[] = []
    const api = new CompanionAPI(async (input, init) => {
      requests.push({ input: String(input), init })
      if (String(input).includes('/resource-actions?')) return response(catalog)
      if (String(input).endsWith('/preview')) return response(preview)
      return response(outcome)
    })
    const controller = new OncallController(api, { now: () => 0, requestID: () => outcome.requestId })
    controller.open(new ScopeManager().replace(1, identity))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    controller.setReplicas(0)
    await controller.prepare()
    expect(controller.snapshot().phase).toBe('confirming')
    await controller.recover('previous-attempt')
    expect(controller.snapshot().phase).toBe('confirming')
    expect(requests.some(request => request.input.includes('/result'))).toBe(false)
    await Promise.all([controller.confirm(), controller.confirm()])
    expect(controller.snapshot().phase).toBe('terminal')
    expect(requests.filter(request => request.input.endsWith('/execute'))).toHaveLength(1)
    expect(JSON.parse(String(requests.find(request => request.input.endsWith('/execute'))!.init!.body))).toEqual({ previewToken: 'preview', requestId: outcome.requestId })
  })

  it('requires a server selection token and sends only the selected target UID', async () => {
    const selected = { ...target, identity: { ...identity, name: 'web-2', uid: 'target-2' } }
    const first = { ...preview, actionId: 'operator.restart', mode: 'selected', allowed: false, previewToken: '', expiresAt: '2030-01-01T00:00:00Z', targets: [target, selected], requiresSelection: true, selectionToken: 'selection' }
    const requests: RequestInit[] = []
    const api = new CompanionAPI(async (input, init) => { requests.push(init!); return String(input).includes('/resource-actions?') ? response({ ...catalog, actions: [{ ...catalog.actions[0], id: 'operator.restart', requiresReplicas: false, modes: [{ id: 'selected', label: 'Select one', selectTarget: true }] }] }) : String(input).endsWith('/preview') && requests.filter(request => request.method === 'POST').length === 1 ? response(first) : response({ ...preview, actionId: 'operator.restart', mode: 'selected', targets: [selected] }) })
    const controller = new OncallController(api, { now: () => 0 })
    controller.open(new ScopeManager().replace(1, identity))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    await controller.prepare()
    expect(controller.snapshot().phase).toBe('selecting')
    await controller.recover('previous-attempt')
    expect(controller.snapshot().phase).toBe('selecting')
    await controller.prepare(selected)
    expect(controller.snapshot().phase).toBe('confirming')
    const bodies = requests.filter(request => request.method === 'POST').map(request => JSON.parse(String(request.body)))
    expect(bodies).toEqual([{ identity, actionId: 'operator.restart', mode: 'selected' }, { identity, actionId: 'operator.restart', mode: 'selected', selectionToken: 'selection', targetUID: 'target-2' }])
  })

  it('retains one request ID after a transport uncertainty and recovers with GET only', async () => {
    const calls: string[] = []
    const unknown = vi.fn()
    const api = new CompanionAPI(async (input, init) => {
      calls.push(`${init?.method} ${String(input)}`)
      if (String(input).includes('/resource-actions?')) return response(catalog)
      if (String(input).endsWith('/preview')) return response(preview)
      if (String(input).includes('/result')) return response({ ...outcome, outcome: 'pending', message: 'Request is in progress; acceptance is not yet confirmed.' })
      throw new TypeError('lost')
    })
    const controller = new OncallController(api, { now: () => 0, requestID: () => outcome.requestId, onUnknown: unknown })
    controller.open(new ScopeManager().replace(1, identity))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    controller.setReplicas(0)
    await controller.prepare(); await controller.confirm()
    expect(controller.snapshot()).toMatchObject({ phase: 'terminal', requestId: outcome.requestId })
    expect(unknown).toHaveBeenCalledWith(outcome.requestId, identity, expect.objectContaining({ target, requestedReplicas: 0 }))
    await controller.recover(outcome.requestId)
    expect(calls.filter(value => value.startsWith('POST') && value.includes('/execute'))).toHaveLength(1)
    expect(calls.some(value => value === `GET /companion/api/v1/resource-actions/result?requestId=${outcome.requestId}`)).toBe(true)
  })

  it('recovers a recorded outcome for the same resource after its resourceVersion changes', async () => {
    const calls: string[] = []
    const api = new CompanionAPI(async (input, init) => {
      calls.push(`${init?.method} ${String(input)}`)
      if (String(input).includes('/resource-actions?')) return response({ ...catalog, identity: { ...identity, resourceVersion: '8' } })
      return response(outcome)
    })
    const controller = new OncallController(api, { now: () => 0 })
    controller.open(new ScopeManager().replace(1, { ...identity, resourceVersion: '8' }))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    await controller.recover(outcome.requestId)
    expect(controller.snapshot()).toMatchObject({ phase: 'terminal', outcome: expect.objectContaining({ requestId: outcome.requestId }) })
    expect(calls.filter(call => call.startsWith('POST'))).toHaveLength(0)
  })

  it('keeps detail polling paused while a confirmation is live, then releases it on cancel', async () => {
    const busy = vi.fn()
    const controller = new OncallController(new CompanionAPI(async input => String(input).includes('/resource-actions?') ? response(catalog) : response(preview)), { now: () => 0, onBusyChange: busy })
    controller.open(new ScopeManager().replace(1, identity))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    controller.setReplicas(0)
    await controller.prepare()
    expect(controller.snapshot().phase).toBe('confirming')
    expect(busy).toHaveBeenLastCalledWith(true)
    controller.cancel()
    expect(busy).toHaveBeenLastCalledWith(false)
  })

  it('refuses an altered replica request, instance or proposed target before execute', async () => {
    for (const altered of [
      { ...preview, requestedReplicas: 4 },
      { ...preview, targets: [{ ...target, identity: { ...identity, uid: 'other' } }] },
      { ...preview, targets: [{ ...target, identity: { ...identity, context: 'other' } }] },
    ]) {
      const execute = vi.fn()
      const controller = new OncallController(new CompanionAPI(async input => {
        if (String(input).includes('/resource-actions?')) return response(catalog)
        if (String(input).endsWith('/preview')) return response(altered)
        return execute()
      }), { now: () => 0 })
      controller.open(new ScopeManager().replace(1, identity))
      await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
      controller.setReplicas(0)
      await controller.prepare()
      await controller.confirm()
      expect(controller.snapshot().phase).toBe('unavailable')
      expect(execute).not.toHaveBeenCalled()
    }
  })
  it('does not replace a recorded outcome when lookup returns a different target', async () => {
    const unknown = vi.fn()
    const recorded = vi.fn()
    const api = new CompanionAPI(async input => String(input).includes('/resource-actions?') ? response(catalog)
      : response({ ...outcome, target: { ...target, identity: { ...identity, uid: 'other' } } }))
    const controller = new OncallController(api, { now: () => 0, onUnknown: unknown, onOutcome: recorded })
    controller.open(new ScopeManager().replace(1, identity))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    await controller.recover(outcome.requestId, { ...preview, target })
    expect(controller.snapshot().lookupError).toContain('last recorded outcome')
    expect(unknown).not.toHaveBeenCalled()
    expect(recorded).not.toHaveBeenCalled()
  })

  it('rejects a preview whose source identity no longer matches the visible resource', async () => {
    const api = new CompanionAPI(async input => String(input).includes('/resource-actions?') ? response(catalog) : response({ ...preview, identity: { ...identity, uid: 'replacement' } }))
    const controller = new OncallController(api, { now: () => 0 })
    controller.open(new ScopeManager().replace(1, identity))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('ready'))
    await controller.prepare()
    expect(controller.snapshot()).toMatchObject({ phase: 'unavailable', message: expect.stringContaining('changed') })
  })
})

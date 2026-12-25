import { describe, expect, it } from 'vitest'
import { CompanionAPI, CompanionAPIError } from './api'

describe('companion API', () => {
  it('uses relative same-origin endpoints and adds CSRF only to authenticated writes', async () => {
    let request!: RequestInit
    const api = new CompanionAPI(async (_input, init) => { request = init!; return new Response(JSON.stringify({ data: { ok: true } }), { headers: { 'Content-Type': 'application/json' } }) })
    api.setSession('csrf', 1)
    await api.request('POST', '/companion/api/v1/logout', { body: {} })
    expect(request.credentials).toBe('same-origin')
    expect(new Headers(request.headers).get('X-Companion-CSRF')).toBe('csrf')
    await expect(api.request('GET', 'https://elsewhere.invalid/companion/api/v1/session')).rejects.toMatchObject({ code: 'invalid_endpoint' })
  })
  it('does not let an obsolete request invalidate a newer generation', async () => {
    let resolve!: (response: Response) => void
    const invalidations: number[] = []
    const api = new CompanionAPI(() => new Promise<Response>(done => { resolve = done }), generation => invalidations.push(generation))
    api.setSession('old', 1)
    const old = api.request('GET', '/companion/api/v1/session')
    api.setSession('new', 2)
    resolve(new Response(JSON.stringify({ error: { code: 'unauthenticated', message: 'ended', retryable: false } }), { status: 401, headers: { 'Content-Type': 'application/json' } }))
    await expect(old).rejects.toBeInstanceOf(CompanionAPIError)
    expect(invalidations).toEqual([1])
  })
  it('calls a supplied fetcher without the API instance as its receiver', async () => {
    let receiver: unknown
    const fetcher = function (this: unknown) {
      receiver = this
      return Promise.resolve(new Response(JSON.stringify({ data: { ok: true } }), { headers: { 'Content-Type': 'application/json' } }))
    }
    await new CompanionAPI(fetcher).request('GET', '/companion/api/v1/session')
    expect(receiver).toBeUndefined()
  })
})

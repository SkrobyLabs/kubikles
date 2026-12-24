import { afterEach, describe, expect, it, vi } from 'vitest'
import { CompanionAPI } from './api'
import { ReadController } from './readController'

const json = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status, headers: { 'Content-Type': 'application/json' } })
const kind = { group: '', version: 'v1', resource: 'pods', kind: 'Pod', label: 'Pods', namespaced: true }
const item = (name: string, uid = name) => ({ identity: { context: 'ctx', group: '', version: 'v1', resource: 'pods', namespace: 'ns', name, uid, resourceVersion: '1' }, kind, createdAt: '2026-01-01T00:00:00Z' })

describe('companion resource reader', () => {
  afterEach(() => vi.useRealTimers())
  it('keeps the whole visible list through refresh and swaps all pages together', async () => {
    let release!: (value: Response) => void
    let refreshing = false
    const reader = new ReadController(new CompanionAPI(async input => {
      const url = new URL(String(input), 'https://test')
      if (url.pathname.endsWith('/kinds')) return json({ kinds: [kind] })
      if (url.pathname.endsWith('/namespaces')) return json({ namespaces: [] })
      if (!refreshing) return json({ items: [item('visible'), item('also-visible')] })
      if (url.searchParams.get('continue')) return new Promise<Response>(resolve => { release = resolve })
      return json({ items: [item('new')], continue: 'next' })
    }))
    await reader.selectContext('ctx')
    refreshing = true
    const pending = reader.refresh()
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect(reader.snapshot()).toMatchObject({ phase: 'refreshing', items: [item('visible'), item('also-visible')] })
    release(json({ items: [item('second-page')] }))
    await pending
    expect(reader.snapshot()).toMatchObject({ phase: 'complete', items: [item('new'), item('second-page')] })
  })
  it('cancels a late detail poll on confirmation and clears actions on a failed identity check', async () => {
    let release!: (value: Response) => void
    let requests = 0
    const reader = new ReadController(new CompanionAPI(async input => {
      const url = new URL(String(input), 'https://test')
      if (url.pathname.endsWith('/kinds')) return json({ kinds: [kind] })
      if (url.pathname.endsWith('/namespaces')) return json({ namespaces: [] })
      if (url.pathname.endsWith('/resource')) {
        requests++
        if (requests === 2) return new Promise<Response>(resolve => { release = resolve })
        if (requests === 3) return errorResponse('stale_resource', 404)
        return json(item('pod'))
      }
      return json({ items: [item('pod')] })
    }))
    await reader.selectContext('ctx')
    await reader.loadDetailRoute({ view: 'detail', ...item('pod').identity })
    const background = reader.loadDetail('pod', 'pod', true)
    expect(reader.snapshot().detail?.identity.name).toBe('pod')
    reader.stopDetailPolling()
    release(json(item('late')))
    await background
    expect(reader.snapshot().detail?.identity.name).toBe('pod')
    await reader.loadDetail('pod', 'pod', true)
    expect(reader.snapshot().detail).toBeUndefined()
    expect(reader.snapshot().error?.code).toBe('stale_resource')
  })
  it('cannot continue discovery after initial context loading is suspended', async () => {
    let release!: (value: Response) => void
    const requests: string[] = []
    const reader = new ReadController(new CompanionAPI(async input => {
      requests.push(String(input))
      if (requests.length === 1) return new Promise<Response>(resolve => { release = resolve })
      return json({ kinds: [], namespaces: [] })
    }))
    const loading = reader.initialize('ctx')
    reader.cancel()
    release(json({ contexts: [{ name: 'ctx' }], initialContext: 'ctx' }))
    await loading
    expect(requests).toEqual(['/companion/api/v1/contexts'])
  })

  it('retries failed discovery and uses the server initial context including slashes', async () => {
    let fail = true
    const calls: URL[] = []
    const reader = new ReadController(new CompanionAPI(async input => {
      const url = new URL(String(input), 'https://test'); calls.push(url)
      if (url.pathname.endsWith('/contexts')) return json({ contexts: [{ name: 'team/dev' }], initialContext: 'team/dev' })
      if (url.pathname.endsWith('/kinds')) return fail ? errorResponse('cluster_unavailable', 503) : json({ kinds: [kind] })
      if (url.pathname.endsWith('/namespaces')) return json({ namespaces: [] })
      return json({ items: [item('recovered')] })
    }))
    await reader.initialize('')
    expect(reader.snapshot().phase).toBe('error')
    fail = false
    await reader.refresh()
    expect(reader.snapshot()).toMatchObject({ context: 'team/dev', phase: 'complete' })
    expect(calls.filter(url => !url.pathname.endsWith('/contexts')).every(url => url.searchParams.get('context') === 'team/dev')).toBe(true)
  })
  it('opens an all-namespace row using its namespace, including direct log routes', async () => {
    const calls: URL[] = []
    const reader = new ReadController(new CompanionAPI(async input => {
      const url = new URL(String(input), 'https://test'); calls.push(url)
      if (url.pathname.endsWith('/kinds')) return json({ kinds: [kind] })
      if (url.pathname.endsWith('/namespaces')) return json({ namespaces: [] })
      if (url.pathname.endsWith('/resource')) return json(item('pod'))
      return json({ items: [item('pod')] })
    }))
    await reader.selectContext('ctx')
    expect(reader.snapshot().namespace).toBe('')
    await reader.loadDetailRoute({ view: 'logs', ...item('pod').identity })
    expect(calls[calls.length - 1]?.searchParams.get('namespace')).toBe('ns')
    expect(reader.snapshot().detail?.identity.name).toBe('pod')
  })
  it('fetches only Pods by default and never loads other discovered kinds until selected', async () => {
    const secrets = { ...kind, resource: 'secrets', kind: 'Secret', label: 'Secrets' }
    const requested: string[] = []
    let catalog = [secrets, kind]
    const reader = new ReadController(new CompanionAPI(async input => {
      const url = new URL(String(input), 'https://test')
      if (url.pathname.endsWith('/kinds')) return json({ kinds: catalog })
      if (url.pathname.endsWith('/namespaces')) return json({ namespaces: [] })
      if (url.pathname.endsWith('/resources')) requested.push(url.searchParams.get('resource') || '')
      return json({ items: [] })
    }))
    await reader.selectContext('ctx')
    expect(requested).toEqual(['pods'])
    catalog = [secrets]
    await reader.selectContext('another-context')
    expect(requested).toEqual(['pods'])
    expect(reader.snapshot().kind).toBeUndefined()
    await reader.selectKind(secrets)
    expect(requested).toEqual(['pods', 'secrets'])
  })
  it('accumulates all pages so a later-page search match is visible', async () => {
    const calls: string[] = []
    const api = new CompanionAPI(async input => {
      const url = String(input); calls.push(url)
      if (url.includes('/contexts')) return json({ contexts: [{ name: 'ctx' }], initialContext: 'ctx' })
      if (url.includes('/kinds')) return json({ kinds: [kind], warnings: ['discovery partial'] })
      if (url.includes('/namespaces')) return json({ namespaces: [{ name: 'ns' }] })
      const page = new URL(url, 'https://test').searchParams.get('continue')
      return json(page ? { items: [item('needle') ] } : { items: Array.from({ length: 200 }, (_, index) => item(`pod-${index}`)), continue: 'next' })
    })
    const reader = new ReadController(api)
    await reader.initialize('ctx')
    reader.setSearch('NEEDLE')
    expect(reader.snapshot().complete).toBe(true)
    expect(reader.filteredItems.map(value => value.identity.name)).toEqual(['needle'])
    expect(reader.snapshot().warnings).toContain('discovery partial')
    const resourceCalls = calls.filter(value => value.includes('/resources'))
    expect(resourceCalls).toHaveLength(2)
    expect(new URL(resourceCalls[0], 'https://test').searchParams).toMatchObject(new URLSearchParams({ context: 'ctx', group: '', version: 'v1', resource: 'pods', namespace: '' }))
    expect(new URL(resourceCalls[1], 'https://test').searchParams.get('continue')).toBe('next')
  })
  it('reports progress while paging, restores loaded rows after clearing search, and never calls a later failure complete', async () => {
    let resolvePage!: (value: Response) => void
    const second = new Promise<Response>(resolve => { resolvePage = resolve })
    const states: string[] = []
    const api = new CompanionAPI(async input => {
      const url = String(input)
      if (url.includes('/kinds')) return json({ kinds: [kind] })
      if (url.includes('/namespaces')) return json({ namespaces: [] })
      return new URL(url, 'https://test').searchParams.get('continue') ? second : json({ items: [item('first')], continue: 'next' })
    })
    const reader = new ReadController(api); reader.subscribe(state => states.push(`${state.phase}:${state.complete}:${state.items.length}`))
    const select = reader.selectContext('ctx')
    await vi.waitFor(() => expect(reader.snapshot()).toMatchObject({ phase: 'loading', complete: false, items: [item('first')] }))
    reader.setSearch('FIRST'); expect(reader.filteredItems).toHaveLength(1)
    reader.setSearch(''); expect(reader.filteredItems).toHaveLength(1)
    resolvePage(errorResponse('cluster_unavailable', 503))
    await select
    expect(reader.snapshot()).toMatchObject({ phase: 'incomplete', complete: false, items: [item('first')] })
    expect(states).toContain('loading:false:1')
  })
  it('bounds repeated continuation tokens and restarts an expired pagination only once', async () => {
    let loopCalls = 0
    const loop = new ReadController(new CompanionAPI(async input => {
      const url = String(input)
      if (url.includes('/kinds')) return json({ kinds: [kind] })
      if (url.includes('/namespaces')) return json({ namespaces: [] })
      loopCalls++; return json({ items: [item(`pod-${loopCalls}`)], continue: 'again' })
    }))
    await loop.selectContext('ctx')
    expect(loop.snapshot()).toMatchObject({ phase: 'incomplete', complete: false, error: expect.objectContaining({ code: 'pagination_loop' }) })
    expect(loopCalls).toBe(2)

    let listCalls = 0
    const restarted = new ReadController(new CompanionAPI(async input => {
      const url = String(input)
      if (url.includes('/kinds')) return json({ kinds: [kind] })
      if (url.includes('/namespaces')) return json({ namespaces: [] })
      listCalls++
      return listCalls === 1 ? errorResponse('pagination_expired', 409) : json({ items: [item('after-restart')] })
    }))
    await restarted.selectContext('ctx')
    expect(restarted.snapshot()).toMatchObject({ phase: 'complete', complete: true })
    expect(restarted.filteredItems.map(value => value.identity.name)).toEqual(['after-restart'])
    expect(listCalls).toBe(2)
  })
  it('does not publish an older context after selection changes', async () => {
    let resolveOld!: (value: Response) => void
    const old = new Promise<Response>(resolve => { resolveOld = resolve })
    const api = new CompanionAPI(async input => {
      const url = String(input)
      if (url.includes('/kinds')) return json({ kinds: [kind] })
      if (url.includes('/namespaces')) return json({ namespaces: [] })
      if (url.includes('context=A')) return old
      return json({ items: [item('from-b')] })
    })
    const reader = new ReadController(api)
    const selectA = reader.selectContext('A')
    await Promise.resolve()
    const selectB = reader.selectContext('B')
    resolveOld(json({ items: [item('from-a')] }))
    await Promise.all([selectA, selectB])
    expect(reader.snapshot().context).toBe('B')
    expect(reader.snapshot().items.map(value => value.identity.name)).toEqual(['from-b'])
  })
  it('retains discovery and namespace authorization warnings without desktop fallback', async () => {
    const calls: string[] = []
    const api = new CompanionAPI(async input => {
      const url = String(input); calls.push(url)
      if (url.includes('/kinds')) return json({ kinds: [kind], warnings: [{ Code: 'partial_discovery', Message: 'Only preferred APIs were discovered.' }] })
      if (url.includes('/namespaces')) return errorResponse('cluster_forbidden', 403)
      return json({ items: [] })
    })
    const reader = new ReadController(api)
    await reader.selectContext('mobile-context')
    expect(reader.snapshot().warnings).toEqual(expect.arrayContaining(['Only preferred APIs were discovered.', 'Namespaces could not be listed. You can use All namespaces or enter a namespace.']))
    expect(calls.every(value => !value.includes('current-context') && !value.includes('desktop'))).toBe(true)
    expect(calls.some(value => value.includes('context=mobile-context'))).toBe(true)
  })
  it('loads a direct detail route in its explicit scope and leaves a safe error for stale or unavailable targets', async () => {
    const calls: string[] = []
    const api = new CompanionAPI(async input => {
      const url = String(input); calls.push(url)
      if (url.includes('/kinds')) return json({ kinds: [kind] })
      if (url.includes('/namespaces')) return json({ namespaces: [] })
      if (url.includes('/resource?')) return errorResponse('stale_resource', 404)
      return json({ items: [] })
    })
    const reader = new ReadController(api)
    await reader.loadDetailRoute({ view: 'detail', context: 'linked-context', group: '', version: 'v1', resource: 'pods', namespace: 'ns', name: 'old-pod', uid: 'old' })
    expect(calls.some(value => value.includes('/resource?context=linked-context') && value.includes('namespace=ns') && value.includes('uid=old'))).toBe(true)
    expect(reader.snapshot()).toMatchObject({ phase: 'error', error: expect.objectContaining({ code: 'stale_resource' }) })
  })
  it('reloads a saved list route before restoring its Back navigation state', async () => {
    let listVersion = 0
    const api = new CompanionAPI(async input => {
      const url = String(input)
      if (url.includes('/kinds')) return json({ kinds: [kind] })
      if (url.includes('/namespaces')) return json({ namespaces: [{ name: 'ns' }] })
      return json({ items: [item(listVersion ? 'after-back' : 'before-detail')] })
    })
    const reader = new ReadController(api)
    await reader.selectContext('ctx')
    listVersion++
    await reader.loadListRoute({ view: 'list', context: 'ctx', group: '', version: 'v1', resource: 'pods', namespace: 'ns' })
    expect(reader.snapshot().items.map(value => value.identity.name)).toEqual(['after-back'])
  })
  it('refreshes the active list at fifteen-second intervals without overlapping work', async () => {
    vi.useFakeTimers()
    let lists = 0
    let release!: (value: Response) => void
    const api = new CompanionAPI(async input => {
      const url = String(input)
      if (url.includes('/resources')) { lists++; return lists === 2 ? new Promise<Response>(resolve => { release = resolve }) : json({ items: [] }) }
      return json({ kinds: [kind], namespaces: [], contexts: [{ name: 'ctx' }], initialContext: 'ctx' })
    })
    const reader = new ReadController(api)
    await reader.selectContext('ctx')
    reader.startPolling(true, true)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(lists).toBe(2)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(lists).toBe(2)
    release(json({ items: [] }))
    await Promise.resolve()
    reader.stopPolling()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(lists).toBe(2)
  })
})

function errorResponse(code: string, status: number) {
  return new Response(JSON.stringify({ error: { code, message: code, retryable: status >= 500 } }), { status, headers: { 'Content-Type': 'application/json' } })
}

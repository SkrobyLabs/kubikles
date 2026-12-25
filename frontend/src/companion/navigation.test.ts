import { describe, expect, it } from 'vitest'
import { clampRestoredScroll, CompanionHistory, listFallback, parseRoute, routeFromIdentity, routeURL, ScopeManager } from './navigation'

const identity = { context: 'ctx', group: '', version: 'v1', resource: 'pods', namespace: 'ns', name: 'pod', uid: 'uid', resourceVersion: '10' }
const kinds = [{ group: '', version: 'v1', resource: 'pods', kind: 'Pod', label: 'Pods', namespaced: true }]

describe('companion navigation', () => {
  it('round trips explicit list and detail identity without credentials', () => {
    const route = routeFromIdentity(identity)
    const url = routeURL(route)
    expect(url).toContain('uid=uid')
    expect(url).not.toContain('resourceVersion')
    expect(parseRoute(url.slice(url.indexOf('?')), kinds)).toEqual(route)
  })
  it('round trips opaque context names while rejecting control characters', () => {
    const route = routeFromIdentity({ ...identity, context: 'arn:aws:eks:region:123:cluster/example' })
    expect(parseRoute(new URL(routeURL(route), 'https://test').search, kinds)).toEqual(route)
    expect(parseRoute(new URL(routeURL({ ...route, context: 'bad\ncontext' }), 'https://test').search, kinds)).toBeNull()
  })
  it('rejects malformed targets and unknown catalog entries', () => {
    expect(parseRoute('?view=detail&context=ctx&version=v1&resource=pods&namespace=ns')).toBeNull()
    expect(parseRoute('?view=list&context=ctx&group=&version=v1&resource=secrets&namespace=', kinds)).toBeNull()
    expect(parseRoute('?view=tools&context=ctx&group=&version=v1&resource=pods&namespace=', kinds)).toBeNull()
  })
  it('invalidates extension scopes on a view replacement', () => {
    const scopes = new ScopeManager()
    const first = scopes.replace(1, identity)
    const second = scopes.replace(1, { ...identity, uid: 'replacement' })
    expect(first.signal.aborted).toBe(true)
    expect(first.isCurrent()).toBe(false)
    expect(second.isCurrent()).toBe(true)
  })
  it('uses browser push/pop state to restore list scope, search, and clamped scroll for screen and browser Back', () => {
    const port = new MemoryHistory()
    const history = new CompanionHistory(port)
    const detail = routeFromIdentity(identity)
    const list = listFallback(detail)
    history.openDetail(detail, list, { search: 'api', scroll: 9_999 })
    expect(port.calls).toEqual([
      ['replace', routeURL(list)],
      ['push', routeURL(detail)],
    ])
    const restored = history.restore(port.entries[0])!
    expect(restored).toMatchObject({ route: list, list: { search: 'api', scroll: 9_999 } })
    expect(clampRestoredScroll(restored.list!.scroll, 420)).toBe(420)
    expect(clampRestoredScroll(-1, 420)).toBe(0)
    expect(history.screenBack(list)).toEqual(list)
    expect(port.backCalls).toBe(1)
  })
  it('provides a derived list fallback for direct, stale, and bfcache-gated detail URLs', () => {
    const detail = routeFromIdentity(identity)
    expect(listFallback(detail)).toEqual({ view: 'list', context: 'ctx', group: '', version: 'v1', resource: 'pods', namespace: 'ns' })
    expect(parseRoute('?view=detail&context=ctx&group=&version=v1&resource=pods&namespace=ns&name=pod&uid=stale', kinds)).toMatchObject({ view: 'detail', uid: 'stale' })
    expect(parseRoute('?view=detail&context=ctx&group=&version=v1&resource=pods&namespace=ns&name=pod&csrf=secret', kinds)).not.toHaveProperty('csrf')
  })
})

class MemoryHistory {
  calls: Array<[string, string]> = []
  entries: unknown[] = []
  backCalls = 0
  replaceState(data: unknown, _unused: string, url?: string | URL | null) { this.entries[0] = data; this.calls.push(['replace', String(url)]) }
  pushState(data: unknown, _unused: string, url?: string | URL | null) { this.entries.push(data); this.calls.push(['push', String(url)]) }
  back() { this.backCalls++ }
}

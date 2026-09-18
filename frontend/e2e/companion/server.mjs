import { createReadStream, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, normalize, resolve } from 'node:path'

const dist = resolve(new URL('../../dist/', import.meta.url).pathname)
const sessions = new Map()
const session = { id: 'simulated-session', label: 'Simulated phone', browser: 'Playwright', pairedAt: '2026-09-16T00:00:00Z', lastSeen: '2026-09-16T00:00:00Z', initialContext: 'ctx-a', csrfToken: 'simulated-csrf' }
const kind = { group: '', version: 'v1', resource: 'pods', kind: 'Pod', label: 'Pods', namespaced: true }
const identity = name => ({ context: 'ctx-a', group: '', version: 'v1', resource: 'pods', namespace: 'acceptance', name, uid: `uid-${name}`, resourceVersion: '1' })
const item = name => ({ identity: identity(name), kind, createdAt: '2026-09-16T00:00:00Z', status: 'Running', ready: { ready: 1, total: 1 }, restarts: 0 })
const detail = name => ({ identity: identity(name), kind, metadata: { name, namespace: 'acceptance', uid: `uid-${name}`, resourceVersion: '1', creationTimestamp: '2026-09-16T00:00:00Z', labels: { fixture: 'companion-acceptance' } }, pod: { phase: 'Running', ready: { ready: 1, total: 1 }, restarts: 0, node: 'simulated-node', containers: name === 'sparse-pod' ? [] : [{ name: 'app', image: 'example/app:1.0.0', init: false, ready: true, restarts: 0 }, { name: 'init', image: 'example/init:1.0.0', init: true, ready: false, restarts: 0 }] } })
const contentType = { '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml' }
const cookies = request => Object.fromEntries((request.headers.cookie || '').split(';').map(part => part.trim().split('=').map(decodeURIComponent)).filter(pair => pair.length === 2))
const state = request => { const id = cookies(request)['companion-e2e-id'] || 'anonymous'; if (!sessions.has(id)) sessions.set(id, { requests: [], posts: 0, resourceCalls: 0 }); return sessions.get(id) }
const json = (response, data, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(status < 400 ? { data } : { error: data })) }

createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1:4173')
  if (url.pathname === '/__companion-e2e__/stats') return json(response, sessions.get(url.searchParams.get('id')) || { requests: [], posts: 0, resourceCalls: 0 })
  if (url.pathname.startsWith('/companion/api/v1/')) {
    const record = state(request); const path = url.pathname; record.requests.push(`${request.method} ${path}${url.search}`)
    if (path.endsWith('/pair') || path.endsWith('/session')) return json(response, session)
    if (path.endsWith('/events')) { response.writeHead(200, { 'content-type': 'text/event-stream' }); return }
    if (path.endsWith('/contexts')) return json(response, { contexts: [{ name: 'ctx-a' }, { name: 'team/dev' }], initialContext: 'ctx-a' })
    if (path.endsWith('/kinds')) return json(response, { kinds: [kind] })
    if (path.endsWith('/namespaces')) return json(response, { namespaces: [{ name: 'acceptance' }] })
    if (path.endsWith('/resources')) {
      record.resourceCalls++
      if (cookies(request)['companion-e2e-revoke-resources'] === '1') return json(response, { code: 'unauthenticated', message: 'The companion session has ended.', retryable: false }, 401)
      return cookies(request)['companion-e2e-fail-resources'] === '1'
        ? json(response, { code: 'cluster_unavailable', message: 'The cluster is unavailable.', retryable: true }, 503)
        : json(response, { items: Array.from({ length: 201 }, (_, index) => item(index === 0 ? 'alpha-pod' : index === 1 ? 'sparse-pod' : `pod-${String(index).padStart(3, '0')}-with-a-long-synthetic-name`)).map(value => ({ ...value, identity: { ...value.identity, context: url.searchParams.get('context') } })) })
    }
    if (path.endsWith('/resource')) { if (url.searchParams.get('namespace') !== 'acceptance') return json(response, { code: 'unsupported_resource', message: 'Namespace required' }, 400); if (cookies(request)['companion-e2e-delay-detail'] === '1') await new Promise(resolveDelay => setTimeout(resolveDelay, 300)); return json(response, detail(url.searchParams.get('name') || 'alpha-pod')) }
    if (path.endsWith('/pods/logs')) return json(response, { text: url.searchParams.get('container') === 'init' ? 'synthetic init log marker\nsecond line' : 'synthetic log marker\nsecond line', truncated: false })
    if (path.endsWith('/pods/eviction-preview')) return json(response, { identity: identity('alpha-pod'), category: 'killable', action: 'Kill', allowed: true, previewToken: 'synthetic-preview', expiresAt: '2030-01-01T00:00:00Z' })
    if (path.endsWith('/pods/evictions')) { record.posts++; return cookies(request)['companion-e2e-unknown-eviction'] === '1' ? json(response, { code: 'eviction_outcome_unknown', message: 'The connection closed after submission.', retryable: false }, 503) : json(response, { outcome: 'accepted', identity: identity('alpha-pod') }) }
    if (path.endsWith('/logout')) return request.socket.destroy()
    return json(response, { code: 'unexpected_request', message: `Unexpected simulated request: ${path}`, retryable: false }, 500)
  }
  const file = resolve(dist, normalize(url.pathname === '/companion/' ? 'companion/index.html' : url.pathname.slice(1)))
  if (!file.startsWith(dist) || !existsSync(file)) { response.writeHead(404); return response.end() }
  response.writeHead(200, { 'content-type': contentType[extname(file)] || 'application/octet-stream' })
  createReadStream(file).pipe(response)
}).listen(4173, '127.0.0.1')

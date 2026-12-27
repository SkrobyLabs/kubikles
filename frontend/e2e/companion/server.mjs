import { createReadStream, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

// Exercise the real browser entries plus a desktop-only test page. Keep the
// fixture and its simulated native methods out of the release dist directory.
const dist = fileURLToPath(new URL('../../node_modules/.cache/companion-test', import.meta.url))
await build({
  logLevel: 'error',
  build: {
    outDir: dist,
    rollupOptions: { input: { desktopTest: fileURLToPath(new URL('desktop.html', import.meta.url)) } },
  },
})
const sessions = new Map()
const session = { id: 'simulated-session', label: 'Simulated phone', browser: 'Playwright', pairedAt: '2026-09-16T00:00:00Z', lastSeen: '2026-09-16T00:00:00Z', initialContext: 'ctx-a', serverFingerprint: '159FA123'.repeat(8), cookieExpiresAt: '2030-05-20T12:30:00Z', csrfToken: 'simulated-csrf' }
const kind = { group: '', version: 'v1', resource: 'pods', kind: 'Pod', label: 'Pods', namespaced: true }
const workloadKind = { group: 'apps', version: 'v1', resource: 'deployments', kind: 'Deployment', label: 'Deployments', namespaced: true }
const identity = name => ({ context: 'ctx-a', group: '', version: 'v1', resource: 'pods', namespace: 'acceptance', name, uid: `uid-${name}`, resourceVersion: '1' })
const item = name => ({ identity: identity(name), kind, createdAt: '2026-09-16T00:00:00Z', status: 'Running', ready: { ready: 1, total: 1 }, restarts: 0 })
const detail = name => ({ identity: identity(name), kind, metadata: { name, namespace: 'acceptance', uid: `uid-${name}`, resourceVersion: '1', creationTimestamp: '2026-09-16T00:00:00Z', labels: { fixture: 'companion-acceptance' } }, pod: { phase: 'Running', ready: { ready: 1, total: 1 }, restarts: 0, node: 'simulated-node', containers: name === 'sparse-pod' ? [] : [{ name: 'app', image: 'example/app:1.0.0', init: false, ready: true, restarts: 0 }, { name: 'init', image: 'example/init:1.0.0', init: true, ready: false, restarts: 0 }] } })
const workloadIdentity = { context: 'ctx-a', group: 'apps', version: 'v1', resource: 'deployments', namespace: 'acceptance', name: 'web', uid: 'uid-web', resourceVersion: '7' }
const workload = { identity: workloadIdentity, kind: workloadKind, metadata: { name: 'web', namespace: 'acceptance', uid: 'uid-web', resourceVersion: '7', creationTimestamp: '2026-09-16T00:00:00Z' }, spec: { replicas: 2 }, status: { replicas: 2, readyReplicas: 2, updatedReplicas: 2, observedGeneration: 8 }, object: { metadata: { generation: 8 } } }
const workloadTarget = { identity: workloadIdentity, kind: 'Deployment', pending: false }
const widgetKind = { group: 'example.io', version: 'v1', resource: 'widgets', kind: 'Widget', label: 'Widgets', namespaced: true }
const widgetIdentity = { context: 'ctx-a', group: 'example.io', version: 'v1', resource: 'widgets', namespace: 'acceptance', name: 'widget', uid: 'uid-widget', resourceVersion: '4' }
const widget = { identity: widgetIdentity, kind: widgetKind, metadata: { name: 'widget', namespace: 'acceptance', uid: 'uid-widget', resourceVersion: '4', creationTimestamp: '2026-09-16T00:00:00Z' }, status: { conditions: [{ type: 'Ready', status: 'True', message: 'A simulated provider condition.' }] } }
const widgetTarget = { identity: { ...widgetIdentity, name: 'widget-target', uid: 'uid-widget-target' }, kind: 'Widget', pending: false }
const contentType = { '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }
const cookies = request => Object.fromEntries((request.headers.cookie || '').split(';').map(part => part.trim().split('=').map(decodeURIComponent)).filter(pair => pair.length === 2))
const state = request => { const id = cookies(request)['companion-e2e-id'] || 'anonymous'; if (!sessions.has(id)) sessions.set(id, { requests: [], posts: 0, resourceCalls: 0, actionSubmitted: false }); return sessions.get(id) }
const json = (response, data, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(status < 400 ? { data } : { error: data })) }
const body = request => new Promise((resolveBody, reject) => { let value = ''; request.on('data', chunk => { value += chunk }); request.on('end', () => resolveBody(value)); request.on('error', reject) })

createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1:4173')
  if (url.pathname === '/__companion-e2e__/stats') return json(response, sessions.get(url.searchParams.get('id')) || { requests: [], posts: 0, resourceCalls: 0 })
  if (url.pathname.startsWith('/companion/api/v1/')) {
    const record = state(request); const path = url.pathname; record.requests.push(`${request.method} ${path}${url.search}`)
    if (path.endsWith('/pair') || path.endsWith('/session')) return json(response, session)
    if (path.endsWith('/events')) { response.writeHead(200, { 'content-type': 'text/event-stream' }); return }
    if (path.endsWith('/contexts')) return json(response, { contexts: [{ name: 'ctx-a' }, { name: 'team/dev' }], initialContext: 'ctx-a' })
    if (path.endsWith('/kinds')) return json(response, { kinds: [kind, workloadKind, widgetKind] })
    if (path.endsWith('/namespaces')) return json(response, { namespaces: [{ name: 'acceptance' }] })
    if (path.endsWith('/resources')) {
      record.resourceCalls++
      if (cookies(request)['companion-e2e-revoke-resources'] === '1') return json(response, { code: 'unauthenticated', message: 'The companion session has ended.', retryable: false }, 401)
      if (cookies(request)['companion-e2e-fail-resources'] === '1') {
        return json(response, { code: 'cluster_unavailable', message: 'The cluster is unavailable.', retryable: true }, 503)
      }
      // Match ResourceSummary on the wire. The detail endpoint alone carries
      // status objects, specs and metadata.
      const context = url.searchParams.get('context')
      const resource = url.searchParams.get('resource')
      if (resource === 'deployments') return json(response, { items: [{
        identity: { ...workloadIdentity, context, resourceVersion: record.actionSubmitted ? '8' : '7' },
        kind: workloadKind, createdAt: workload.metadata.creationTimestamp, ready: { ready: 2, total: 2 },
      }] })
      if (resource === 'widgets') return json(response, { items: [{
        identity: { ...widgetIdentity, context }, kind: widgetKind, createdAt: widget.metadata.creationTimestamp,
      }] })
      const items = Array.from({ length: 201 }, (_, index) => item(index === 0 ? 'alpha-pod' : index === 1 ? 'sparse-pod' : 'pod-' + String(index).padStart(3, '0') + '-with-a-long-synthetic-name'))
      return json(response, { items: items.map(value => ({ ...value, identity: { ...value.identity, context } })) })
    }
    if (path.endsWith('/resource-events')) return json(response, { identity: workloadIdentity, checkedAt: '2026-09-16T00:00:00Z', events: [{ type: 'Warning', reason: 'SyntheticWarning', message: 'A bounded simulated warning.', count: 1, lastTimestamp: '2026-09-16T00:00:00Z' }], truncated: false })
    if (path.endsWith('/resource-actions')) {
      if (cookies(request)['companion-e2e-catalog-error'] === '1') return json(response, { code: 'cluster_unavailable', message: 'Action list unavailable.', retryable: true }, 503)
      const source = url.searchParams.get('resource') === 'widgets' ? widgetIdentity : workloadIdentity
      return json(response, { identity: { ...source, resourceVersion: record.actionSubmitted && source.resource === 'deployments' ? '8' : source.resourceVersion }, actions: source.resource === 'widgets' ? [{ id: 'operator.restart', label: 'Restart Widget', description: 'Restart exactly one provider target.', modes: [{ id: 'selected', label: 'Select one', selectTarget: true }], requiresReplicas: false }] : [{ id: 'workload.scale', label: 'Scale', description: 'Change the requested replica count.', modes: [{ id: 'single', label: 'One target', selectTarget: false }], requiresReplicas: true, currentReplicas: 2 }] })
    }
    if (path.endsWith('/resource-actions/preview')) {
      const input = JSON.parse(await body(request)); const source = input.identity.resource === 'widgets' ? widgetIdentity : workloadIdentity
      if (input.actionId === 'operator.restart') record.widgetAction = true
      if (input.actionId === 'operator.restart' && !input.targetUID) return json(response, { identity: source, actionId: input.actionId, mode: input.mode, label: 'Restart Widget', summary: '', allowed: false, previewToken: '', expiresAt: '', targets: [widgetTarget], requiresSelection: true, selectionToken: 'simulated-selection' })
      return json(response, { identity: source, actionId: input.actionId, mode: input.mode, label: input.actionId === 'operator.restart' ? 'Restart Widget' : 'Scale', summary: input.actionId === 'operator.restart' ? 'Restart the selected Widget target.' : 'Scale this Deployment to the requested replica count.', allowed: true, previewToken: 'simulated-preview', expiresAt: '2030-01-01T00:00:00Z', targets: [input.actionId === 'operator.restart' ? widgetTarget : workloadTarget], requiresSelection: false, currentReplicas: input.actionId === 'operator.restart' ? undefined : 2, requestedReplicas: input.actionId === 'operator.restart' ? undefined : 0 })
    }
    if (path.endsWith('/resource-actions/execute')) { record.posts++; record.actionSubmitted = true; const requestId = JSON.parse(await body(request)).requestId; const isWidget = record.widgetAction === true; const source = isWidget ? widgetIdentity : workloadIdentity; const target = isWidget ? widgetTarget : workloadTarget; if (cookies(request)['companion-e2e-unknown-action'] === '1') return json(response, { code: 'transport_unknown', message: 'The connection closed after submission.', retryable: true }, 503); return json(response, { requestId, outcome: 'accepted', identity: source, target, actionId: isWidget ? 'operator.restart' : 'workload.scale', label: isWidget ? 'Restart Widget' : 'Scale', message: 'The simulated update was accepted.', checkedAt: '2026-09-16T00:00:00Z', generation: isWidget ? undefined : 9 }) }
    if (path.endsWith('/resource-actions/result')) { const isWidget = url.searchParams.get('resource') === 'widgets'; const source = isWidget ? widgetIdentity : workloadIdentity; const target = isWidget ? widgetTarget : workloadTarget; return json(response, { requestId: url.searchParams.get('requestId'), outcome: cookies(request)['companion-e2e-unknown-action'] === '1' ? 'pending' : 'accepted', identity: source, target, actionId: isWidget ? 'operator.restart' : 'workload.scale', label: isWidget ? 'Restart Widget' : 'Scale', message: cookies(request)['companion-e2e-unknown-action'] === '1' ? 'Request is in progress; acceptance is not yet confirmed.' : 'The simulated update remains accepted.', checkedAt: '2026-09-16T00:00:01Z', generation: isWidget ? undefined : 9 }) }
    if (path.endsWith('/resource')) { if (url.searchParams.get('namespace') !== 'acceptance') return json(response, { code: 'unsupported_resource', message: 'Namespace required' }, 400); if (cookies(request)['companion-e2e-delay-detail'] === '1') await new Promise(resolveDelay => setTimeout(resolveDelay, 300)); if (url.searchParams.get('resource') === 'deployments') return json(response, { ...workload, identity: { ...workloadIdentity, resourceVersion: record.actionSubmitted ? '8' : '7' }, metadata: { ...workload.metadata, resourceVersion: record.actionSubmitted ? '8' : '7' }, object: { metadata: { generation: record.actionSubmitted ? 9 : 8 } } }); return json(response, url.searchParams.get('resource') === 'widgets' ? widget : detail(url.searchParams.get('name') || 'alpha-pod')) }
    if (path.endsWith('/pods/logs') && url.searchParams.get('follow') === 'true') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
      response.write('event: status\ndata: {"state":"streaming","message":"Following the simulated container."}\n\n')
      let sequence = 0
      const line = () => response.write('event: log\ndata: ' + JSON.stringify({ text: 'Simulated line ' + ++sequence, truncated: false }) + '\n\n')
      for (let i = 0; i < 70; i++) line()
      const timer = setInterval(line, 75)
      response.on('close', () => clearInterval(timer))
      return
    }
    if (path.endsWith('/pods/logs')) return json(response, { text: url.searchParams.get('container') === 'init' ? 'synthetic init log marker\nsecond line' : 'synthetic log marker\nsecond line', truncated: false })
    if (path.endsWith('/pods/eviction-preview')) return json(response, { identity: identity('alpha-pod'), category: 'killable', action: 'Kill', allowed: true, previewToken: 'synthetic-preview', expiresAt: '2030-01-01T00:00:00Z' })
    if (path.endsWith('/pods/evictions')) { record.posts++; return cookies(request)['companion-e2e-unknown-eviction'] === '1' ? json(response, { code: 'eviction_outcome_unknown', message: 'The connection closed after submission.', retryable: false }, 503) : json(response, { outcome: 'accepted', identity: identity('alpha-pod') }) }
    if (path.endsWith('/logout')) return request.socket.destroy()
    return json(response, { code: 'unexpected_request', message: `Unexpected simulated request: ${path}`, retryable: false }, 500)
  }
  const shell = url.pathname === '/companion/' ? 'companion/index.html' : url.pathname === '/companion/preview/' ? 'companion/preview/index.html' : undefined
  const file = resolve(dist, normalize(shell || url.pathname.slice(1)))
  if (!file.startsWith(dist + sep) || !existsSync(file)) { response.writeHead(404); return response.end() }
  if (shell) response.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors ${shell === 'companion/index.html' ? "'self'" : "'none'"}; form-action 'self'`)
  response.writeHead(200, { 'content-type': contentType[extname(file)] || 'application/octet-stream' })
  createReadStream(file).pipe(response)
}).listen(4173, '127.0.0.1')

import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CompanionAPI } from './api'
import { ResourceDetailView } from './PodDetailView'
import { ScopeManager } from './navigation'
import type { ResourceDetail } from './types'

const api = new CompanionAPI(async () => new Response())
const detail: ResourceDetail = { identity: { context: 'ctx', group: '', version: 'v1', resource: 'pods', namespace: 'ns', name: 'pod', uid: 'u', resourceVersion: '1' }, kind: { group: '', version: 'v1', resource: 'pods', kind: 'Pod', label: 'Pods', namespaced: true }, metadata: { name: 'pod', namespace: 'ns', uid: 'u', resourceVersion: '1', creationTimestamp: '2026-01-01T00:00:00Z', labels: { app: 'demo' } }, pod: { phase: 'Running', ready: { ready: 1, total: 1 }, restarts: 2, node: 'node-a', containers: [{ name: 'main', image: 'demo:v1', init: false, ready: true, restarts: 2 }, { name: 'setup', image: 'setup:v1', init: true, ready: false, restarts: 0 }] } }

describe('companion detail presentation', () => {
  it('renders tolerant pod identity and container fields as text', () => {
    const scope = new ScopeManager().replace(1, detail.identity)
    const html = renderToStaticMarkup(<ResourceDetailView detail={detail} scope={scope} api={api} onOpenLogs={() => {}} onRefresh={() => {}} />)
    expect(html).toContain('Context')
    expect(html).toContain('node-a')
    expect(html).toContain('Init container')
    expect(html).toContain('Refresh details')
  })
  it('never renders secret extras, while generic JSON remains escaped and wraps', () => {
    const secret: ResourceDetail = { ...detail, identity: { ...detail.identity, resource: 'secrets', name: 'secret' }, kind: { ...detail.kind, resource: 'secrets', kind: 'Secret', label: 'Secrets' }, pod: undefined, object: { data: { password: 'do-not-render' }, spec: { unsafe: '<script>alert(1)</script>' } } }
    const scope = new ScopeManager().replace(1, secret.identity)
    const html = renderToStaticMarkup(<ResourceDetailView detail={secret} scope={scope} api={api} onOpenLogs={() => {}} onRefresh={() => {}} />)
    expect(html).toContain('Secret values are never available')
    expect(html).not.toContain('do-not-render')
    expect(html).not.toContain('<script>')
  })
  it('renders escaped generic specification and status fields without exposing raw markup', () => {
    const generic: ResourceDetail = { ...detail, identity: { ...detail.identity, resource: 'widgets', name: 'widget' }, kind: { ...detail.kind, resource: 'widgets', kind: 'Widget', label: 'Widgets' }, pod: undefined, spec: { note: '<script>unsafe</script>' }, status: { phase: 'Ready' } }
    const scope = new ScopeManager().replace(1, generic.identity)
    const html = renderToStaticMarkup(<ResourceDetailView detail={generic} scope={scope} api={api} onOpenLogs={() => {}} onRefresh={() => {}} />)
    expect(html).toContain('Specification')
    expect(html).toContain('Status')
    expect(html).toContain('&lt;script&gt;unsafe&lt;/script&gt;')
    expect(html).not.toContain('<script>unsafe</script>')
  })
  it('shows workload readiness and CRD conditions without inferring generic action recovery', () => {
    const workload = { ...detail, pod: undefined, kind: { ...detail.kind, group: 'apps', resource: 'deployments', kind: 'Deployment', label: 'Deployments' }, object: { metadata: { generation: 4 } }, spec: { replicas: 3 }, status: { readyReplicas: 2, updatedReplicas: 2, observedGeneration: 3 } }
    const crd = { ...detail, pod: undefined, kind: { ...detail.kind, group: 'example.io', resource: 'widgets', kind: 'Widget', label: 'Widgets' }, status: { conditions: [{ type: 'Ready', status: 'True', message: 'Provider reported ready.' }] } }
    const scope = new ScopeManager().replace(1, detail.identity)
    expect(renderToStaticMarkup(<ResourceDetailView detail={workload} scope={scope} api={api} onOpenLogs={() => {}} onRefresh={() => {}} />)).toContain('Recovery pending/unknown')
    const html = renderToStaticMarkup(<ResourceDetailView detail={crd} scope={scope} api={api} onOpenLogs={() => {}} onRefresh={() => {}} />)
    expect(html).toContain('Provider reported ready.')
    expect(html).not.toContain('recovered')
  })
  it('requires the retained accepted generation and matching UID before calling a workload recovered', () => {
    const workload = { ...detail, pod: undefined, identity: { ...detail.identity, group: 'apps', resource: 'deployments', uid: 'workload-uid', resourceVersion: '9' }, kind: { ...detail.kind, group: 'apps', resource: 'deployments', kind: 'Deployment', label: 'Deployments' }, object: { metadata: { generation: 9 } }, status: { readyReplicas: 2, observedGeneration: 8 } }
    const accepted = { requestId: 'r', outcome: 'accepted' as const, identity: { ...workload.identity, resourceVersion: '7' }, target: { identity: { ...workload.identity, resourceVersion: '7' }, kind: 'Deployment', pending: false }, actionId: 'workload.scale', label: 'Scale', message: 'Accepted', checkedAt: '', generation: 9 }
    const scope = new ScopeManager().replace(1, workload.identity)
    const pending = renderToStaticMarkup(<ResourceDetailView detail={workload} scope={scope} api={api} onOpenLogs={() => {}} onRefresh={() => {}} actionResult={{ requestId: 'r', message: 'Accepted', outcome: accepted, identity: accepted.identity }} />)
    expect(pending).toContain('Recovery pending/unknown')
    const recovered = renderToStaticMarkup(<ResourceDetailView detail={{ ...workload, spec: { replicas: 2 }, status: { readyReplicas: 2, updatedReplicas: 2, observedGeneration: 9 } }} scope={scope} api={api} onOpenLogs={() => {}} onRefresh={() => {}} actionResult={{ requestId: 'r', message: 'Accepted', outcome: accepted, identity: accepted.identity }} />)
    expect(recovered).toContain('Ready now')
    const observed = { ...workload, spec: { replicas: 3 }, status: { replicas: 2, readyReplicas: 2, updatedReplicas: 2, observedGeneration: 9 } }
    const scaling = renderToStaticMarkup(<ResourceDetailView detail={observed} scope={scope} api={api} onOpenLogs={() => {}} onRefresh={() => {}} actionResult={{ requestId: 'r', message: 'Accepted', outcome: accepted, identity: accepted.identity }} />)
    expect(scaling).toContain('2/3 ready')
    expect(scaling).toContain('Recovery pending/unknown')
    expect(scaling).not.toContain('Ready now')
    const daemon = { ...workload, kind: { ...workload.kind, resource: 'daemonsets' }, status: { desiredNumberScheduled: 3, currentNumberScheduled: 3, updatedNumberScheduled: 2, numberReady: 1 } }
    const scheduled = renderToStaticMarkup(<ResourceDetailView detail={daemon} scope={scope} api={api} onOpenLogs={() => {}} onRefresh={() => {}} />)
    expect(scheduled).toContain('1/3 ready')
    expect(scheduled).toContain('2 updated')
    const wrongUID = renderToStaticMarkup(<ResourceDetailView detail={workload} scope={scope} api={api} onOpenLogs={() => {}} onRefresh={() => {}} actionResult={{ requestId: 'r', message: 'Accepted', outcome: accepted, identity: { ...accepted.identity, uid: 'replacement' } }} />)
    expect(wrongUID).not.toContain('Ready now')
    expect(wrongUID).not.toContain('accepted action readiness')
  })
  it('tolerates sparse pod data and keeps title, context, namespace, and Back controls accessible', () => {
    const sparse = { ...detail, identity: { ...detail.identity, namespace: '', name: '' }, metadata: { ...detail.metadata, creationTimestamp: '' }, pod: { containers: [] } } as unknown as ResourceDetail
    const scope = new ScopeManager().replace(1, sparse.identity)
    expect(() => renderToStaticMarkup(<main><button type="button" aria-label="Back to resource list">Back</button><h1>{sparse.identity.name || 'Resource'}</h1><ResourceDetailView detail={sparse} scope={scope} api={api} onOpenLogs={() => {}} onRefresh={() => {}} /></main>)).not.toThrow()
    const html = renderToStaticMarkup(<main><button type="button" aria-label="Back to resource list">Back</button><h1>Resource</h1><ResourceDetailView detail={sparse} scope={scope} api={api} onOpenLogs={() => {}} onRefresh={() => {}} /></main>)
    expect(html).toContain('aria-label="Back to resource list"')
    expect(html).toContain('Namespace')
    expect(html).toContain('Context')
    expect(html).toContain('Unknown')
  })
  it('passes only the current verified identity and cancellation scope to future extensions', () => {
    const scopes = new ScopeManager()
    const first = scopes.replace(4, detail.identity)
    let captured: { identity: string; signal: AbortSignal; current: boolean } | undefined
    renderToStaticMarkup(<ResourceDetailView detail={detail} scope={first} api={api} onOpenLogs={() => {}} onRefresh={() => {}} renderExtension={extension => { captured = { identity: extension.identity.uid, signal: extension.signal, current: extension.isCurrent() }; return <span>Extension slot</span> }} />)
    expect(captured).toMatchObject({ identity: 'u', current: true })
    const replacement = scopes.replace(4, { ...detail.identity, uid: 'new' })
    expect(captured!.signal.aborted).toBe(true)
    expect(first.isCurrent()).toBe(false)
    expect(replacement.isCurrent()).toBe(true)
    let opened = 0
    const oldCallback = () => { if (first.isCurrent()) opened++ }
    oldCallback()
    expect(opened).toBe(0)
  })
})

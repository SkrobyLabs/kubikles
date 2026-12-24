import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CompanionAPI } from './api'
import { LogsView } from './LogsView'
import { ScopeManager } from './navigation'
import type { ResourceDetail } from './types'

const detail: ResourceDetail = { identity: { context: 'ctx', group: '', version: 'v1', resource: 'pods', namespace: 'ns', name: '<pod>', uid: 'uid', resourceVersion: '1' }, kind: { group: '', version: 'v1', resource: 'pods', kind: 'Pod', label: 'Pods', namespaced: true }, metadata: { name: '<pod>', namespace: 'ns', uid: 'uid', resourceVersion: '1', creationTimestamp: '' }, pod: { phase: 'Running', ready: { ready: 1, total: 1 }, restarts: 0, containers: [{ name: 'main', image: 'x', init: false, ready: true, restarts: 0 }, { name: 'setup', image: 'x', init: true, ready: false, restarts: 0 }] } }

describe('companion logs view', () => {
  it('renders a plain-text full-screen viewer with labelled selection and controls', () => {
    const api = new CompanionAPI(async () => new Response(JSON.stringify({ data: { text: '<b>log</b>\\u001b[31m', truncated: false } }), { headers: { 'Content-Type': 'application/json' } }))
    const html = renderToStaticMarkup(<LogsView detail={detail} scope={new ScopeManager().replace(1, detail.identity)} api={api} validateSession={async () => true} onBack={() => {}} />)
    expect(html).toContain('aria-label="Back to pod details"')
    expect(html).toContain('aria-label="Log container"')
    expect(html).toContain('Start follow')
    expect(html).not.toContain('Stop follow')
    expect(html).toContain('Previous container')
    expect(html).toContain('Wrap lines')
    expect(html).toContain('Jump to latest')
    expect(html).toContain('&lt;pod&gt;')
    expect(html).not.toContain('<pod>')
  })
})

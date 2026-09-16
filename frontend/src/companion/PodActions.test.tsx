import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ActionConfirmation } from './PodActions'

const preview = { identity: { context: 'ctx', group: '', version: 'v1', resource: 'pods', namespace: 'ns', name: '<pod>', uid: 'uid', resourceVersion: '1' }, category: 'reschedulable' as const, action: 'Evict' as const, allowed: true, previewToken: 'token', expiresAt: '2030-01-01T00:00:00Z', owner: { kind: 'Deployment', name: '<owner>', uid: 'owneruid' } }

describe('pod action confirmation', () => {
  it('names its controls and exact scope without replacement or completion promises', () => {
    const html = renderToStaticMarkup(<ActionConfirmation preview={preview} submitting={false} onCancel={() => {}} onConfirm={() => {}} />)
    expect(html).toContain('Cancel')
    expect(html).toContain('Confirm Evict')
    expect(html).toContain('ctx')
    expect(html).toContain('ns')
    expect(html).toContain('&lt;pod&gt;')
    expect(html).toContain('&lt;owner&gt;')
    expect(html).toContain('graceful Kubernetes eviction')
    expect(html).toContain('may replace')
    expect(html).not.toContain('<pod>')
    expect(html).not.toContain('will replace')
    expect(html).not.toContain('completed')
  })
})

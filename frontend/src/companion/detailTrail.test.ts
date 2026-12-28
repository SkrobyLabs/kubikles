import { describe, expect, it } from 'vitest'
import { fieldReferences, resolveReference } from './detailTrail'

const from = { context: 'a', group: '', version: 'v1', resource: 'pods', namespace: 'ns', name: 'web', uid: 'pod-uid', resourceVersion: '5' }
const deployment = { group: 'apps', version: 'v1', kind: 'Deployment', label: 'Deployments', resource: 'deployments', namespaced: true }
const node = { ...deployment, group: '', kind: 'Node', resource: 'nodes', namespaced: false }
const owner = { kind: 'Deployment', name: 'web', uid: 'real-uid' }
describe('phone detail references', () => {
  it('requires a unique discovered version, context and valid scope', () => {
    const kinds = [deployment, { ...deployment, group: 'other.io' }, node]
    expect(resolveReference(from, kinds, owner)).toBeUndefined()
    expect(resolveReference(from, kinds, { ...owner, apiVersion: 'apps/v1' })).toEqual({
      view: 'detail', context: 'a', group: 'apps', version: 'v1', resource: 'deployments', namespace: 'ns', name: 'web', uid: 'real-uid',
    })
    expect(resolveReference(from, kinds, { ...owner, apiVersion: 'apps/v2' })).toBeUndefined()
    expect(resolveReference(from, [deployment], { ...owner, name: 'web/x' })).toBeUndefined()
    expect(resolveReference(from, [deployment], { ...owner, uid: '' })).toBeUndefined()
    expect(resolveReference(from, kinds, { kind: 'Node', apiVersion: 'v1', name: 'node-1' })).toMatchObject({ namespace: '', name: 'node-1' })
    expect(resolveReference(from, kinds, { kind: 'Node', name: 'node-1', namespace: 'wrong' })).toBeUndefined()
  })
  it('traces known fields and typed references without interpreting ordinary names as owners', () => {
    const scaleTargetRef = { apiVersion: 'apps/v1', kind: 'Deployment', name: 'web' }
    expect(fieldReferences(from, 'Status', { scaleTargetRef })).toEqual([])
    expect(fieldReferences(from, 'Annotations', { ref: { ...scaleTargetRef, uid: 'old' } })).toEqual([])
    expect(fieldReferences(from, 'Status', { links: [{ ...scaleTargetRef, uid: 'old' }] })).toEqual([
      { field: 'status.links[0]', ref: { ...scaleTargetRef, uid: 'old' } },
    ])
    expect(fieldReferences({ ...from, group: 'autoscaling', resource: 'horizontalpodautoscalers' }, 'Specification', { scaleTargetRef }))
      .toEqual([{ field: 'spec.scaleTargetRef', ref: scaleTargetRef }])
    expect(fieldReferences(from, 'Specification', { serviceAccountName: 'robot' }))
      .toEqual([{ field: 'spec.serviceAccountName', ref: { apiVersion: 'v1', kind: 'ServiceAccount', name: 'robot' } }])
  })
})

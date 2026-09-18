import { expect, it } from 'vitest'
import { groupResourceKinds } from './resourceGroups'
import type { ResourceKind } from './types'

const kind = (group: string, resource: string): ResourceKind => ({ group, resource, version: 'v1', label: resource, kind: resource, namespaced: true })
it('keeps desktop ordering and separates custom kinds with built-in names', () => {
  const sections = groupResourceKinds([kind('example.test', 'pods'), kind('apps', 'deployments'), kind('', 'pods'), kind('', 'nodes'), kind('', 'persistentvolumeclaims')])
  expect(sections.map(section => section.title)).toEqual(['Cluster', 'Workloads', 'Storage', 'Custom Resources'])
  expect(sections[1].items.map(item => item.resource)).toEqual(['pods', 'deployments'])
  expect(sections[3].apiGroups[0]).toMatchObject({ group: 'example.test', items: [{ resource: 'pods' }] })
})

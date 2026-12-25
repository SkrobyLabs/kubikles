import fixture from '../../../pkg/companion/testdata/contract.json'
import { describe, expect, it } from 'vitest'
import type { APIError, ResourceDetail, ResourceIdentity, ResourceKind, ResourceSummary, SessionInfo } from './types'

type ContractFixture = {
  resourceIdentity: ResourceIdentity
  resourceKind: ResourceKind
  resourceSummary: ResourceSummary
  resourceDetail: ResourceDetail
  apiError: APIError
  sessionInfo: SessionInfo
}

describe('companion wire contract', () => {
  it('consumes the shared identity, summary, detail, error, and session fixture', () => {
    const contract: ContractFixture = fixture

    expect(contract.resourceIdentity).toMatchObject({
      context: 'production-eu',
      namespace: 'payments',
      uid: 'a1b2c3d4',
      resourceVersion: '8675309',
    })
    expect(contract.resourceKind.namespaced).toBe(true)
    expect(contract.resourceSummary.ready).toEqual({ ready: 3, total: 3 })
    expect(contract.resourceSummary.restarts).toBe(2)
    expect(contract.resourceDetail.metadata.labels).toEqual({ app: 'ledger' })
    expect(contract.resourceDetail.object).toMatchObject({ apiVersion: 'apps/v1', spec: { replicas: 3 } })
    expect(contract.apiError.retryable).toBe(true)
    expect(contract.sessionInfo.initialContext).toBe('production-eu')
  })
})

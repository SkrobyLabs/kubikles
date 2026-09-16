export interface ResourceIdentity {
  context: string
  group: string
  version: string
  resource: string
  namespace: string
  name: string
  uid: string
  resourceVersion: string
}

export interface ResourceKind {
  group: string
  version: string
  resource: string
  kind: string
  label: string
  namespaced: boolean
}

export interface Readiness {
  ready: number
  total: number
}

export interface ResourceSummary {
  identity: ResourceIdentity
  kind: ResourceKind
  createdAt: string
  status?: string
  ready?: Readiness
  restarts?: number
}

export interface APIError {
  code: string
  message: string
  retryable: boolean
}

// ID is a management identifier, never a bearer credential. CSRFToken is only
// supplied to same-origin authenticated code by the future companion service.
export interface SessionInfo {
  id: string
  label: string
  browser: string
  pairedAt: string
  lastSeen: string
  initialContext: string
  csrfToken: string
}

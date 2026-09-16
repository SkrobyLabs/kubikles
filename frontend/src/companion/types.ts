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

export interface OwnerReference {
  kind: string
  name: string
  uid: string
  controller: boolean
}

export interface ResourceMetadata {
  name: string
  namespace?: string
  uid: string
  resourceVersion: string
  creationTimestamp: string
  deletionTimestamp?: string
  labels?: Record<string, string>
  annotations?: Record<string, string>
  ownerReferences?: OwnerReference[]
  finalizers?: string[]
}

export interface PodContainer {
  name: string
  image: string
  init: boolean
  ready: boolean
  restarts: number
  state?: unknown
  lastState?: unknown
}

export interface PodView {
  phase: string
  ready: Readiness
  restarts: number
  node?: string
  owner?: OwnerReference
  containers: PodContainer[]
}

export interface ResourceDetail {
  identity: ResourceIdentity
  kind: ResourceKind
  metadata: ResourceMetadata
  spec?: unknown
  status?: unknown
  object?: Record<string, unknown>
  pod?: PodView
}

export interface APIError {
  code: string
  message: string
  retryable: boolean
}

export interface PodLogHistory {
  text: string
  truncated: boolean
}

export interface PodLogFrame {
  text: string
  truncated: boolean
}

export interface PodLogStatus {
  state: 'streaming' | 'ended'
  message: string
}

export interface EvictionOwner {
  kind: string
  name: string
  uid: string
}

export interface EvictionPreview {
  identity: ResourceIdentity
  category: 'killable' | 'reschedulable' | 'daemon'
  action: 'Kill' | 'Evict'
  owner?: EvictionOwner
  allowed: boolean
  reason?: string
  previewToken: string
  expiresAt: string
}

export interface EvictionOutcome {
  outcome: 'accepted'
  identity?: ResourceIdentity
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

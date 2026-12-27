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
  apiVersion?: string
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

export interface ActionMode {
  id: string
  label: string
  selectTarget: boolean
}

export interface ActionOption {
  id: string
  label: string
  description: string
  modes: ActionMode[]
  requiresReplicas: boolean
  currentReplicas?: number
}

export interface ActionCatalog {
  identity: ResourceIdentity
  actions: ActionOption[]
}

export interface ActionTarget {
  identity: ResourceIdentity
  kind: string
  pending: boolean
}

export interface ActionPreview {
  identity: ResourceIdentity
  actionId: string
  mode: string
  label: string
  summary: string
  allowed: boolean
  reason?: string
  previewToken: string
  expiresAt: string
  targets: ActionTarget[]
  selectionToken?: string
  requiresSelection: boolean
  currentReplicas?: number
  requestedReplicas?: number
}

export interface ActionOutcome {
  requestId: string
  outcome: 'accepted' | 'pending' | 'failed' | 'unknown'
  identity: ResourceIdentity
  target: ActionTarget
  actionId: string
  label: string
  message: string
  checkedAt: string
  generation?: number
  errorCode?: string
}

export interface ResourceEvent {
  type: string
  reason: string
  message: string
  count: number
  lastTimestamp: string
}

export interface ResourceEvents {
  identity: ResourceIdentity
  checkedAt: string
  events: ResourceEvent[]
  truncated: boolean
}

export interface APIError {
  code: string
  message: string
  retryable: boolean
}

export interface PodLogHistory {
  text: string
  truncated: boolean
  lastLineTruncated?: boolean
}

export interface PodLogFrame {
  text: string
  truncated: boolean
  more?: boolean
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
// used by authenticated requests and omitted from all view models.
export interface SessionInfo {
  id: string
  label: string
  browser: string
  pairedAt: string
  lastSeen: string
  cookieExpiresAt?: string
  initialContext: string
  serverFingerprint?: string
  csrfToken: string
}

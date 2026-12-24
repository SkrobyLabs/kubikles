import type React from 'react'
import type { CompanionAPI } from './api'
import type { ViewScope } from './navigation'
import type { ActionOutcome, ResourceDetail, ResourceEvents } from './types'
import { PodActions } from './PodActions'
import { ResourceActions } from './ResourceActions'
import { formatAge, formatWhen } from '../utils/formatting'

export type DetailExtension = (scope: Pick<ViewScope, 'identity' | 'signal' | 'isCurrent'>) => React.ReactNode
type DetailProps = {
  detail: ResourceDetail
  scope: ViewScope
  api: CompanionAPI
  onOpenLogs: () => void
  onRefresh: () => void
  onActionTerminal?: (message: string) => void
  onActionUncertain?: () => void
  events?: ResourceEvents
  actionResult?: { requestId: string; message: string; outcome?: ActionOutcome; identity: ResourceDetail['identity'] }
  onActionOutcome?: (outcome: ActionOutcome) => void
  onActionUnknown?: (requestId: string, identity: ResourceDetail['identity']) => void
  onActionBusyChange?: (busy: boolean) => void
  renderExtension?: DetailExtension
}

export function PodDetailView({ detail, scope, api, onOpenLogs, onRefresh, onActionTerminal, onActionUncertain, onActionBusyChange, renderExtension }: DetailProps) {
  const pod = detail.pod
  if (!pod) return null
  return <section aria-label="Pod details" className="companion-details">
    <div className="companion-detail-actions">
      <button type="button" className="companion-primary" onClick={() => scope.isCurrent() && onOpenLogs()}>Logs</button>
      <button type="button" onClick={() => scope.isCurrent() && onRefresh()}>Refresh details</button>
    </div>
    <dl>
      <Row label="Phase" value={pod.phase || 'Unknown'} />
      <Row label="Readiness" value={pod.ready ? String(pod.ready.ready) + '/' + pod.ready.total : 'Unknown'} />
      <Row label="Restarts" value={String(pod.restarts ?? 0)} />
      <Row label="Age" value={detail.metadata.creationTimestamp ? formatAge(detail.metadata.creationTimestamp) : 'Unknown'} />
      <Row label="Namespace" value={detail.identity.namespace || 'Cluster scoped'} />
      <Row label="Context" value={detail.identity.context} />
      <Row label="Node" value={pod.node || 'Not assigned'} />
      <Row label="Owner" value={pod.owner ? pod.owner.kind + '/' + pod.owner.name : 'None'} />
    </dl>
    <h2>Containers</h2>
    <ul className="companion-container-list">
      {(pod.containers || []).map(container => <li key={String(container.init) + '/' + container.name}>
        <strong>{container.name || 'Unnamed container'}</strong>
        <span>{container.init ? 'Init container' : 'Container'} · {container.image || 'Image unavailable'}</span>
        <span>{container.ready ? 'Ready' : containerState(container.state)} · {container.restarts ?? 0} {container.restarts === 1 ? 'restart' : 'restarts'}</span>
        <Json title="Current state" value={container.state} />
        <Json title="Previous state" value={container.lastState} />
      </li>)}
    </ul>
    {!pod.containers?.length ? <p>Container details are unavailable.</p> : null}
    <Metadata detail={detail} />
    <div className="companion-resource-actions">
      <PodActions scope={scope} api={api} onRefresh={onRefresh} onTerminal={onActionTerminal}
        onUncertain={onActionUncertain} onBusyChange={onActionBusyChange} />
    </div>
    {scope.isCurrent() ? renderExtension?.(scope) : null}
  </section>
}

function containerState(value: unknown) {
  const state = asRecord(value)
  if (state.waiting) return String(asRecord(state.waiting).reason || 'Waiting')
  if (state.terminated) return String(asRecord(state.terminated).reason || 'Terminated')
  return state.running ? 'Running, not ready' : 'Not ready'
}

export function ResourceDetailView(props: DetailProps) {
  const { detail, scope, api, onRefresh, events, actionResult, onActionOutcome, onActionUnknown, onActionBusyChange, renderExtension } = props
  const secret = detail.kind.group === '' && detail.kind.resource === 'secrets'
  if (detail.pod) return <PodDetailView {...props} />
  return <section aria-label="Resource details" className="companion-details">
    <div className="companion-detail-actions">
      <button type="button" onClick={() => scope.isCurrent() && onRefresh()}>Refresh details</button>
    </div>
    <dl>
      <Row label="Kind" value={detail.kind.label || detail.kind.kind} />
      <Row label="Namespace" value={detail.identity.namespace || 'Cluster scoped'} />
      <Row label="Context" value={detail.identity.context} />
      <Row label="UID" value={detail.identity.uid} />
      <Row label="Age" value={detail.metadata.creationTimestamp ? formatAge(detail.metadata.creationTimestamp) : 'Unknown'} />
    </dl>
    <Health detail={detail} events={events} actionResult={actionResult} />
    <Metadata detail={detail} />
    {secret ? <p>Secret values are never available in Companion.</p> : <>
      <Json title="Specification" value={detail.spec ?? detail.object?.spec} />
      <Json title="Status" value={detail.status ?? detail.object?.status} />
    </>}
    {scope.isCurrent() && onActionOutcome && onActionUnknown && onActionBusyChange
      ? <ResourceActions scope={scope} api={api} result={actionResult} onOutcome={onActionOutcome}
          onUnknown={onActionUnknown} onBusyChange={onActionBusyChange} onRefresh={onRefresh} />
      : null}
    {scope.isCurrent() ? renderExtension?.(scope) : null}
  </section>
}

function Metadata({ detail }: { detail: ResourceDetail }) {
  return <>
    <Json title="Labels" value={detail.metadata.labels} />
    <Json title="Annotations" value={detail.metadata.annotations} />
    <Json title="Finalizers" value={detail.metadata.finalizers} />
  </>
}
function Row({ label, value }: { label: string; value: string }) { return <><dt>{label}</dt><dd>{value}</dd></> }
function Json({ title, value }: { title: string; value: unknown }) {
  if (value === undefined || value === null || (typeof value === 'object' && !Object.keys(value as object).length)) return null
  return <details><summary>{title}</summary><pre>{JSON.stringify(value, null, 2)}</pre></details>
}

function Health({ detail, events, actionResult }: { detail: ResourceDetail; events?: ResourceEvents; actionResult?: { outcome?: ActionOutcome; identity: ResourceDetail['identity'] } }) {
  const status = asRecord(detail.status ?? detail.object?.status)
  const spec = asRecord(detail.spec ?? detail.object?.spec)
  const generation = asNumber(asRecord(detail.object?.metadata).generation)
  const observed = asNumber(status.observedGeneration)
  const counts = workloadCounts(detail, status, spec)
  const conditions = Array.isArray(status.conditions) ? status.conditions.slice(0, 10) : []
  const warnings = (events?.events || []).filter(event => event.type.toLowerCase() === 'warning').slice(0, 5)
  const accepted = actionResult?.outcome?.outcome === 'accepted' && sameResource(actionResult.identity, detail.identity)
    ? actionResult.outcome : undefined
  const waiting = generation !== undefined && observed !== undefined && observed < generation
  const recovery = accepted
    ? recoveryMessage(detail, counts, accepted.generation, observed, waiting)
    : waiting ? 'Recovery pending/unknown. The controller has yet to observe generation ' + generation + '.' : undefined
  if (!counts && !conditions.length && !warnings.length && !events?.checkedAt && !recovery) return null
  return <section className="companion-health" aria-label="Live health">
    <h2>Live health</h2>
    {counts ? <p>{counts.ready ?? '?'}/{counts.desired ?? '?'} ready{counts.updated === undefined ? '' : ', ' + counts.updated + ' updated'}</p> : null}
    {recovery ? <p>{recovery}</p> : null}
    {conditions.length ? <ul>{conditions.map((condition, index) => {
      const value = asRecord(condition)
      const message = String(value.message || value.reason || '').slice(0, 2048)
      return <li key={String(value.type) + index}>
        <strong>{String(value.type || 'Condition')} · {String(value.status || 'Unknown')}</strong>
        {message ? ' — ' + message : null}
      </li>
    })}</ul> : null}
    {warnings.length ? <>
      <h3>Latest warnings</h3>
      <ul>{warnings.map((warning, index) => <li key={String(warning.lastTimestamp) + index}>
        <strong>{warning.reason}</strong> {warning.message.slice(0, 2048)}{warning.count > 1 ? ' (' + warning.count + ')' : ''}
      </li>)}</ul>
    </> : null}
    {events?.checkedAt ? <p>Last checked <time dateTime={events.checkedAt}>{formatWhen(events.checkedAt)}</time></p> : null}
  </section>
}

function asRecord(value: unknown): Record<string, unknown> { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {} }
function asNumber(value: unknown): number | undefined { return typeof value === 'number' && Number.isFinite(value) ? value : undefined }
function sameResource(a: ResourceDetail['identity'], b: ResourceDetail['identity']) { return a.context === b.context && a.group === b.group && a.version === b.version && a.resource === b.resource && a.namespace === b.namespace && a.name === b.name && a.uid === b.uid }
function knownWorkload(detail: ResourceDetail) { return detail.kind.group === 'apps' && ['deployments', 'statefulsets', 'daemonsets'].includes(detail.kind.resource) }
function workloadCounts(detail: ResourceDetail, status: Record<string, unknown>, spec: Record<string, unknown>) {
  const daemon = detail.kind.group === 'apps' && detail.kind.resource === 'daemonsets'
  const desired = asNumber(daemon ? status.desiredNumberScheduled : spec.replicas)
  const ready = asNumber(daemon ? status.numberReady : status.readyReplicas)
  const updated = asNumber(daemon ? status.updatedNumberScheduled : status.updatedReplicas)
  const current = asNumber(daemon ? status.currentNumberScheduled : status.replicas)
  if (desired === undefined && ready === undefined && updated === undefined) return undefined
  return { desired, ready, updated, current }
}

function recoveryMessage(detail: ResourceDetail, counts: ReturnType<typeof workloadCounts>, generation: number | undefined,
  observed: number | undefined, waiting: boolean) {
  if (!knownWorkload(detail)) return 'Recovery status is unknown for this custom resource.'
  if (waiting || generation === undefined || observed === undefined || observed < generation) {
    return 'Recovery pending/unknown. Waiting for the controller to observe the change.'
  }
  // Observing an action does not imply that the updated replicas are ready.
  if (counts?.desired === 0 && counts.current === 0) return 'Scaled to zero. The controller reports no replicas.'
  if (counts?.desired && counts.ready === counts.desired && counts.updated === counts.desired &&
      (counts.current === undefined || counts.current === counts.desired)) {
    return 'Ready now. All requested replicas are updated and ready.'
  }
  return 'Recovery pending/unknown. The controller saw the change. Check the updated and ready counts.'
}

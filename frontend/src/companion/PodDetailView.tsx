import type React from 'react'
import type { CompanionAPI } from './api'
import type { ViewScope } from './navigation'
import type { ActionOutcome, ResourceDetail, ResourceEvents } from './types'
import { PodActions } from './PodActions'
import { ResourceActions } from './ResourceActions'
import { formatAge } from '../utils/formatting'

export type DetailExtension = (scope: Pick<ViewScope, 'identity' | 'signal' | 'isCurrent'>) => React.ReactNode
type DetailProps = { detail: ResourceDetail; scope: ViewScope; api: CompanionAPI; onOpenLogs: () => void; onRefresh: () => void; onActionTerminal?: (message: string) => void; onActionUncertain?: () => void; events?: ResourceEvents; actionResult?: { requestId: string; message: string; outcome?: ActionOutcome; identity: ResourceDetail['identity'] }; onActionOutcome?: (outcome: ActionOutcome) => void; onActionUnknown?: (requestId: string, identity: ResourceDetail['identity']) => void; onActionBusyChange?: (busy: boolean) => void; renderExtension?: DetailExtension }

export function PodDetailView({ detail, scope, api, onOpenLogs, onRefresh, onActionTerminal, onActionUncertain, renderExtension }: DetailProps) {
  const pod = detail.pod
  if (!pod) return null
  return <section aria-label="Pod details" className="companion-details">
    <dl><Row label="Name" value={detail.identity.name} /><Row label="Namespace" value={detail.identity.namespace || 'Cluster scoped'} /><Row label="Context" value={detail.identity.context} /><Row label="Phase" value={pod.phase || 'Unknown'} /><Row label="Readiness" value={`${pod.ready?.ready ?? 0}/${pod.ready?.total ?? 0}`} /><Row label="Restarts" value={String(pod.restarts ?? 0)} /><Row label="Age" value={detail.metadata.creationTimestamp ? formatAge(detail.metadata.creationTimestamp) : 'Unknown'} /><Row label="Node" value={pod.node || 'Not assigned'} /><Row label="Owner" value={pod.owner ? `${pod.owner.kind}/${pod.owner.name}` : 'None'} /></dl>
    <Metadata detail={detail} />
    <h2>Containers</h2>
    <ul className="companion-container-list">{(pod.containers || []).map(container => <li key={`${container.init}/${container.name}`}><strong>{container.name || 'Unnamed container'}</strong><span>{container.init ? 'Init container' : 'Container'} · {container.image || 'Image unavailable'}</span><span>{container.state ? JSON.stringify(container.state) : container.ready ? 'Ready' : 'State unavailable'} · {container.restarts ?? 0} restarts</span></li>)}</ul>
    <div className="companion-detail-actions"><button type="button" onClick={() => scope.isCurrent() && onOpenLogs()}>Logs</button><button type="button" onClick={() => scope.isCurrent() && onRefresh()}>Refresh details</button></div><PodActions scope={scope} api={api} onRefresh={onRefresh} onTerminal={onActionTerminal} onUncertain={onActionUncertain} />{scope.isCurrent() ? renderExtension?.(scope) : null}
  </section>
}

export function ResourceDetailView({ detail, scope, api, onOpenLogs, onRefresh, onActionTerminal, onActionUncertain, events, actionResult, onActionOutcome, onActionUnknown, onActionBusyChange, renderExtension }: DetailProps) {
  const secret = detail.kind.group === '' && detail.kind.resource === 'secrets'
  if (detail.pod) return <PodDetailView detail={detail} scope={scope} api={api} onOpenLogs={onOpenLogs} onRefresh={onRefresh} onActionTerminal={onActionTerminal} onActionUncertain={onActionUncertain} renderExtension={renderExtension} />
  return <section aria-label="Resource details" className="companion-details"><dl><Row label="Name" value={detail.identity.name} /><Row label="Kind" value={detail.kind.label || detail.kind.kind} /><Row label="Namespace" value={detail.identity.namespace || 'Cluster scoped'} /><Row label="Context" value={detail.identity.context} /><Row label="UID" value={detail.identity.uid} /><Row label="Age" value={detail.metadata.creationTimestamp ? formatAge(detail.metadata.creationTimestamp) : 'Unknown'} /></dl><Health detail={detail} events={events} actionResult={actionResult} /><Metadata detail={detail} />{secret ? <p>Secret values are never available in Companion.</p> : <><Json title="Specification" value={detail.spec ?? detail.object?.spec} /><Json title="Status" value={detail.status ?? detail.object?.status} /></>}<button type="button" onClick={() => scope.isCurrent() && onRefresh()}>Refresh details</button>{scope.isCurrent() && onActionOutcome && onActionUnknown && onActionBusyChange ? <ResourceActions scope={scope} api={api} result={actionResult} onOutcome={onActionOutcome} onUnknown={onActionUnknown} onBusyChange={onActionBusyChange} onRefresh={onRefresh} /> : null}{scope.isCurrent() ? renderExtension?.(scope) : null}</section>
}

function Metadata({ detail }: { detail: ResourceDetail }) { return <><Json title="Labels" value={detail.metadata.labels} /><Json title="Annotations" value={detail.metadata.annotations} /><Json title="Finalizers" value={detail.metadata.finalizers} /></> }
function Row({ label, value }: { label: string; value: string }) { return <><dt>{label}</dt><dd>{value}</dd></> }
function Json({ title, value }: { title: string; value: unknown }) { if (value === undefined || value === null || (typeof value === 'object' && !Object.keys(value as object).length)) return null; return <section><h2>{title}</h2><pre>{JSON.stringify(value, null, 2)}</pre></section> }

function Health({ detail, events, actionResult }: { detail: ResourceDetail; events?: ResourceEvents; actionResult?: { outcome?: ActionOutcome; identity: ResourceDetail['identity'] } }) {
  const status = asRecord(detail.status ?? detail.object?.status)
  const spec = asRecord(detail.spec ?? detail.object?.spec)
  const generation = asNumber(asRecord(detail.object?.metadata).generation)
  const observed = asNumber(status.observedGeneration)
  const replicas = workloadSummary(detail, status, spec)
  const conditions = Array.isArray(status.conditions) ? status.conditions.slice(0, 10) : []
  const warnings = (events?.events || []).filter(event => event.type.toLowerCase() === 'warning').slice(0, 5)
  const actionGeneration = actionResult?.outcome?.outcome === 'accepted' && sameResource(actionResult.identity, detail.identity) ? actionResult.outcome.generation : undefined
  const recovery = actionResult?.outcome?.outcome === 'accepted' && sameResource(actionResult.identity, detail.identity)
    ? knownWorkload(detail)
      ? typeof actionGeneration === 'number' && typeof observed === 'number' && observed >= actionGeneration
        ? `Ready now: the controller observed action generation ${actionGeneration}.`
        : 'Recovery pending/unknown: accepted action readiness has not been observed at its action generation.'
      : 'Recovery status is unknown for this custom resource.'
    : undefined
  if (!replicas && !conditions.length && !warnings.length && !events?.checkedAt && !recovery) return null
  return <section className="companion-health" aria-label="Live health"><h2>Live health</h2>{replicas ? <p>{replicas}</p> : null}{recovery ? <p>{recovery}</p> : generation !== undefined && observed !== undefined && observed < generation ? <p>Recovery pending/unknown: the controller has not observed generation {generation} yet.</p> : null}{conditions.length ? <ul>{conditions.map((condition, index) => { const value = asRecord(condition); const message = String(value.message || value.reason || value.type || 'Condition').slice(0, 2048); return <li key={`${String(value.type)}-${index}`}>{String(value.type || 'Condition')}: {String(value.status || 'Unknown')} — {message}</li> })}</ul> : null}{warnings.length ? <><h3>Latest warnings</h3><ul>{warnings.map((warning, index) => <li key={`${warning.lastTimestamp}-${index}`}>{warning.reason}: {warning.message.slice(0, 2048)}{warning.count > 1 ? ` (${warning.count})` : ''}</li>)}</ul></> : null}{events?.checkedAt ? <p>Last checked {events.checkedAt}</p> : null}</section>
}
function asRecord(value: unknown): Record<string, unknown> { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {} }
function asNumber(value: unknown): number | undefined { return typeof value === 'number' && Number.isFinite(value) ? value : undefined }
function sameResource(a: ResourceDetail['identity'], b: ResourceDetail['identity']) { return a.context === b.context && a.group === b.group && a.version === b.version && a.resource === b.resource && a.namespace === b.namespace && a.name === b.name && a.uid === b.uid }
function knownWorkload(detail: ResourceDetail) { return detail.kind.group === 'apps' && ['deployments', 'statefulsets', 'daemonsets'].includes(detail.kind.resource) }
function workloadSummary(detail: ResourceDetail, status: Record<string, unknown>, spec: Record<string, unknown>) {
  const desired = asNumber(status.replicas) ?? asNumber(spec.replicas)
  const ready = asNumber(status.readyReplicas) ?? asNumber(status.availableReplicas) ?? asNumber(status.currentNumberScheduled)
  const updated = asNumber(status.updatedReplicas) ?? asNumber(status.updatedNumberScheduled)
  if (desired === undefined && ready === undefined && updated === undefined) return undefined
  const label = detail.kind.label || detail.kind.kind
  return `${label}: ${ready ?? 0}/${desired ?? '?'} ready${updated === undefined ? '' : `, ${updated} updated`}.`
}

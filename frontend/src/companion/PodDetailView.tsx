import type React from 'react'
import type { CompanionAPI } from './api'
import type { ViewScope } from './navigation'
import type { ResourceDetail } from './types'
import { PodActions } from './PodActions'
import { formatAge } from '../utils/formatting'

export type DetailExtension = (scope: Pick<ViewScope, 'identity' | 'signal' | 'isCurrent'>) => React.ReactNode
type DetailProps = { detail: ResourceDetail; scope: ViewScope; api: CompanionAPI; onOpenLogs: () => void; onRefresh: () => void; onActionTerminal?: (message: string) => void; onActionUncertain?: () => void; renderExtension?: DetailExtension }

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

export function ResourceDetailView({ detail, scope, api, onOpenLogs, onRefresh, onActionTerminal, renderExtension }: DetailProps) {
  const secret = detail.kind.group === '' && detail.kind.resource === 'secrets'
  if (detail.pod) return <PodDetailView detail={detail} scope={scope} api={api} onOpenLogs={onOpenLogs} onRefresh={onRefresh} onActionTerminal={onActionTerminal} renderExtension={renderExtension} />
  return <section aria-label="Resource details" className="companion-details"><dl><Row label="Name" value={detail.identity.name} /><Row label="Kind" value={detail.kind.label || detail.kind.kind} /><Row label="Namespace" value={detail.identity.namespace || 'Cluster scoped'} /><Row label="Context" value={detail.identity.context} /><Row label="UID" value={detail.identity.uid} /><Row label="Age" value={detail.metadata.creationTimestamp ? formatAge(detail.metadata.creationTimestamp) : 'Unknown'} /></dl><Metadata detail={detail} />{secret ? <p>Secret values are never available in Companion.</p> : <><Json title="Specification" value={detail.spec ?? detail.object?.spec} /><Json title="Status" value={detail.status ?? detail.object?.status} /></>}<button type="button" onClick={() => scope.isCurrent() && onRefresh()}>Refresh details</button>{scope.isCurrent() ? renderExtension?.(scope) : null}</section>
}

function Metadata({ detail }: { detail: ResourceDetail }) { return <><Json title="Labels" value={detail.metadata.labels} /><Json title="Annotations" value={detail.metadata.annotations} /><Json title="Finalizers" value={detail.metadata.finalizers} /></> }
function Row({ label, value }: { label: string; value: string }) { return <><dt>{label}</dt><dd>{value}</dd></> }
function Json({ title, value }: { title: string; value: unknown }) { if (value === undefined || value === null || (typeof value === 'object' && !Object.keys(value as object).length)) return null; return <section><h2>{title}</h2><pre>{JSON.stringify(value, null, 2)}</pre></section> }

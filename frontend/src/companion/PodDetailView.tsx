import { useState, type ReactNode } from 'react'
import { DetailFields, Json, ReferenceLink, useDisclosure, type DetailNavigation } from './DetailFields'
import { Icon } from './Icon'
import { health } from './ResourceListView'
import type { CompanionAPI } from './api'
import type { ViewScope } from './navigation'
import type { ActionOutcome, PodContainer, ResourceDetail, ResourceEvents } from './types'
import type { ReviewedAction } from './oncallController'
import { PodActions } from './PodActions'
import { ResourceActions, type RetainedResult } from './ResourceActions'
import { formatAge, formatWhen } from '../utils/formatting'

export type DetailExtension = (scope: Pick<ViewScope, 'identity' | 'signal' | 'isCurrent'>) => ReactNode
type DetailProps = DetailNavigation & {
  detail: ResourceDetail
  scope: ViewScope
  api: CompanionAPI
  onOpenLogs: (container?: string, previous?: boolean, field?: string) => void
  locked?: boolean
  onRefresh: () => void
  onActionTerminal?: (message: string) => void
  onActionUncertain?: () => void
  events?: ResourceEvents
  actionResult?: RetainedResult
  onActionOutcome?: (outcome: ActionOutcome, review?: ReviewedAction) => void
  onActionUnknown?: (requestId: string, identity: ResourceDetail['identity'], review?: ReviewedAction) => void
  onActionBusyChange?: (busy: boolean) => void
  renderExtension?: DetailExtension
}

export function PodDetailView({ detail, scope, api, onOpenLogs, onRefresh, onActionTerminal, onActionUncertain, onActionBusyChange, renderExtension, locked }: DetailProps) {
  const pod = detail.pod
  const containers = pod?.containers || []
  // Highlight failures on entry without shuffling a reader's open rows each poll.
  const [priority] = useState(() => new Set(containers.filter(container => needsInspection(container, pod?.phase)).map(container => container.name)))
  if (!pod) return null
  const ordered = [...containers].sort((a, b) => Number(priority.has(b.name)) - Number(priority.has(a.name)))
  const owner = pod.owner && pod.owner.kind + '/' + pod.owner.name
  return <section aria-label="Pod details" className="companion-details">
    <p className="sr-only"><span className="sr-only">Context </span>{detail.identity.context}
      {' · '}<span className="sr-only">Namespace </span>{detail.identity.namespace || 'Unknown'}</p>
    <p className="companion-phase">
      <span data-health={health({ status: pod.phase, ready: pod.ready })}>{pod.phase || 'Unknown'}</span>
      {pod.ready ? <span>{pod.ready.ready} of {pod.ready.total} ready</span> : <span>Readiness unknown</span>}
    </p>
    <dl className="companion-vitals">
      <div><Row label="Restarts" value={String(pod.restarts ?? 0)} /></div>
      <div><Row label="Age" value={ageOf(detail)} /></div>
      <div><dt>Node</dt><dd>{pod.node
        ? <ReferenceLink field="node" target={{ kind: 'Node', apiVersion: 'v1', name: pod.node }}>{pod.node}</ReferenceLink>
        : 'Not assigned'}</dd></div>
      <div><dt>Owner</dt><dd>{owner && pod.owner?.uid
        ? <ReferenceLink field="owner" target={pod.owner}>{owner}</ReferenceLink>
        : owner || 'None'}</dd></div>
    </dl>
    <button type="button" className="companion-primary companion-open-logs" data-field="logs" onClick={() => scope.isCurrent() && onOpenLogs()}>
      <Icon name="logs" size={19} /> Logs
    </button>
    <h2>Containers <small>{containers.length}</small></h2>
    <ul className="companion-container-list">
      {ordered.map(container => <ContainerRow key={String(container.init) + '/' + container.name}
        container={container} expanded={priority.has(container.name)}
        onLogs={(previous, field) => scope.isCurrent() && onOpenLogs(container.name, previous, field)} />)}
    </ul>
    {!containers.length ? <p>Container details are unavailable.</p> : null}
    <Metadata detail={detail} />
    <Json title="Specification" value={detail.spec ?? detail.object?.spec} />
    <Json title="Status" value={detail.status ?? detail.object?.status} />
    <div className="companion-resource-actions">
      {locked ? <p>Check the pod status before considering another action.</p>
        : <PodActions scope={scope} api={api} onRefresh={onRefresh} onTerminal={onActionTerminal}
          onUncertain={onActionUncertain} onBusyChange={onActionBusyChange} />}
    </div>
    {scope.isCurrent() ? renderExtension?.(scope) : null}
  </section>
}

function ageOf(detail: ResourceDetail) {
  const created = detail.metadata.creationTimestamp
  return created && !created.startsWith('0001-') ? formatAge(created) : 'Unknown'
}

function needsInspection(container: PodContainer, phase?: string) {
  if (container.ready || phase === 'Succeeded') return false
  const terminated = asRecord(asRecord(container.state).terminated)
  return !container.init || !!asRecord(container.state).waiting || (Number(terminated.exitCode) > 0)
}

function ContainerRow({ container, expanded, onLogs }: { container: PodContainer; expanded: boolean; onLogs: (previous: boolean, field: string) => void }) {
  const id = 'container/' + container.name
  const disclosure = useDisclosure(id, expanded)
  const exit = useDisclosure(id + '/exit')
  const state = container.ready ? 'Ready' : containerState(container.state)
  const prior = asRecord(asRecord(container.lastState).terminated)
  return <li><details {...disclosure}>
    <summary>
      <strong>{container.name || 'Unnamed container'}</strong>
      <span>{container.init ? 'Init container' : 'Container'}</span>
      <small><span data-health={health({ status: state })}>{state}</span>
        {container.restarts ?? 0} {container.restarts === 1 ? 'restart' : 'restarts'}</small>
    </summary>
    {disclosure.open ? <div className="companion-container-body">
      <p>{container.image || 'Image unavailable'}</p>
      {Object.keys(prior).length > 0 && <details {...exit} className="phone-exit">
        <summary>Last exit · {String(prior.reason || 'Terminated')}{prior.exitCode !== undefined ? ' · ' + String(prior.exitCode) : ''}</summary>
        {exit.open && <>
          {typeof prior.finishedAt === 'string' && <p>Finished {formatWhen(prior.finishedAt)}</p>}
          {typeof prior.message === 'string' && prior.message && <p>{prior.message}</p>}
          <button type="button" data-field={id + '/previous'} aria-label={'Previous logs for ' + container.name}
            onClick={() => onLogs(true, id + '/previous')}><Icon name="logs" size={16} /> Previous logs</button>
        </>}
      </details>}
      <Json title="Current state" id={id + '/state'} value={container.state} />
      <Json title="Previous state" id={id + '/lastState'} value={container.lastState} />
      <button type="button" data-field={id + '/current'} aria-label={'Logs for ' + container.name} onClick={() => onLogs(false, id + '/current')}><Icon name="logs" size={16} /> Container logs</button>
    </div> : null}
  </details></li>
}

function containerState(value: unknown) {
  const state = asRecord(value)
  if (state.waiting) return String(asRecord(state.waiting).reason || 'Waiting')
  if (state.terminated) return String(asRecord(state.terminated).reason || 'Terminated')
  return state.running ? 'Running, not ready' : 'Not ready'
}

export function ResourceDetailView(props: DetailProps) {
  const { detail, kinds, position, follow } = props
  return <DetailFields key={detail.identity.uid} identity={detail.identity} kinds={kinds} position={position} follow={follow}>
    <DetailBody {...props} />
  </DetailFields>
}

function DetailBody(props: DetailProps) {
  const { detail, scope, api, onRefresh, events, actionResult, onActionOutcome, onActionUnknown, onActionBusyChange, renderExtension } = props
  const secret = detail.kind.group === '' && detail.kind.resource === 'secrets'
  if (detail.pod) return <PodDetailView key={detail.identity.uid} {...props} />
  return <section aria-label="Resource details" className="companion-details">
    <Health detail={detail} events={events} actionResult={actionResult} />
    <dl>
      <Row label="Kind" value={detail.kind.kind || detail.kind.label} />
      <Row label="Namespace" value={detail.identity.namespace || 'Cluster scoped'} />
      <Row label="Context" value={detail.identity.context} />
      <Row label="Age" value={ageOf(detail)} />
      <dt>UID</dt><dd className="companion-uid"><span>{detail.identity.uid}</span><CopyUID uid={detail.identity.uid} /></dd>
    </dl>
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

function CopyUID({ uid }: { uid: string }) {
  const [result, setResult] = useState('')
  return <button type="button" className="companion-copy" aria-label="Copy UID" onClick={async () => {
    try { await navigator.clipboard.writeText(uid); setResult('Copied') }
    catch { setResult('Select the UID to copy it') }
  }}>
    <Icon name="copy" size={18} />{result ? <small role="status">{result}</small> : null}
  </button>
}

function Metadata({ detail }: { detail: ResourceDetail }) {
  return <>
    {detail.metadata.ownerReferences?.map((owner, index) => owner.uid && owner.uid !== detail.pod?.owner?.uid &&
      <div className="phone-owner-field" key={owner.uid || index}>
        <span>{owner.controller ? 'Controller' : 'Owner'}</span>
        <ReferenceLink field={'metadata.ownerReferences[' + index + ']'} target={owner}>{owner.kind}/{owner.name}</ReferenceLink>
      </div>)}
    <Json title="Labels" value={detail.metadata.labels} />
    <Json title="Annotations" value={detail.metadata.annotations} />
    <Json title="Finalizers" value={detail.metadata.finalizers} />
  </>
}
function Row({ label, value }: { label: string; value: string }) { return <><dt>{label}</dt><dd>{value}</dd></> }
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
    {counts ? <p className="companion-phase">
      <span data-health={counts.ready === undefined || counts.desired === undefined || counts.desired === 0 ? 'neutral'
        : counts.ready < counts.desired || waiting ? 'pending' : 'ready'}>{counts.ready ?? '?'}/{counts.desired ?? '?'} ready</span>
      {counts.updated !== undefined ? <span>{counts.updated} updated</span> : null}
    </p> : null}
    {recovery ? <p>{recovery}</p> : null}
    {conditions.length ? <ul>{conditions.map((condition, index) => {
      const value = asRecord(condition)
      const message = String(value.message || value.reason || '').slice(0, 2048)
      const label = String(value.type || 'Condition') + ' · ' + String(value.status || 'Unknown')
      return <li key={String(value.type) + index}>{message.length > 96
        ? <details><summary>{label}</summary><p>{message}</p></details>
        : <><strong>{label}</strong>{message ? ' — ' + message : null}</>}</li>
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

import type { ReadState } from './readController'
import type { ResourceKind, ResourceSummary } from './types'
import { formatAge } from '../utils/formatting'

type Props = {
  state: ReadState
  items: ResourceSummary[]
  onContext: (context: string) => void
  onNamespace: (namespace: string) => void
  onKind: (kind: ResourceKind) => void
  onSearch: (search: string) => void
  onRefresh: () => void
  onOpen: (item: ResourceSummary) => void
}

export function ResourceListView({ state, items, onContext, onNamespace, onKind, onSearch, onRefresh, onOpen }: Props) {
  const namespaced = state.kind?.namespaced ?? false
  const searching = state.search.trim() !== ''
  return <section className="companion-content" aria-label="Resources">
    <div className="companion-selectors">
      <label>Context<select aria-label="Kubernetes context" value={state.context} onChange={e => onContext(e.target.value)}><option value="">Select context</option>{state.contexts.map(context => <option key={context}>{context}</option>)}</select></label>
      <label>Namespace<select aria-label="Namespace" disabled={!namespaced} value={state.namespace} onChange={e => onNamespace(e.target.value)}><option value="">All namespaces</option>{state.namespaces.map(namespace => <option key={namespace}>{namespace}</option>)}</select></label>
      <label>Kind<select aria-label="Resource kind" value={state.kind ? `${state.kind.group}/${state.kind.version}/${state.kind.resource}` : ''} onChange={e => { const kind = state.kinds.find(value => `${value.group}/${value.version}/${value.resource}` === e.target.value); if (kind) onKind(kind) }}><option value="">Select resource kind</option>{state.kinds.map(kind => <option key={`${kind.group}/${kind.version}/${kind.resource}`} value={`${kind.group}/${kind.version}/${kind.resource}`}>{kind.label}</option>)}</select></label>
    </div>
    {state.warnings.map(warning => <p className="companion-warning" role="status" key={warning}>{warning}</p>)}
    <div className="companion-toolbar"><label className="companion-search">Search <input aria-label="Search resources by name" value={state.search} onChange={e => onSearch(e.target.value)} placeholder="Filter by name" /></label><button type="button" onClick={onRefresh}>Refresh</button></div>
    {state.phase === 'loading' || state.phase === 'refreshing' ? <p role="status">{state.phase === 'refreshing' ? 'Refreshing resources…' : 'Loading resources…'} {items.length ? `${items.length} fetched; more resources may arrive.` : ''}</p> : null}
    {searching && !state.complete ? <p role="status">Search covers fetched resources; results are incomplete until loading finishes.</p> : null}
    {state.error ? <p className="companion-error" role="alert">{resourceError(state.error.code, state.error.message)}</p> : null}
    {!state.error && state.phase === 'complete' && !items.length ? <p role="status">No resources match this scope.</p> : null}
    <ul className="companion-resource-list" aria-live="polite">
      {items.map(item => <li key={`${item.identity.uid}/${item.identity.name}`}><button type="button" onClick={() => onOpen(item)}><strong>{item.identity.name}</strong>{item.identity.namespace ? <span>{item.identity.namespace}</span> : null}<small>{summary(item)}</small></button></li>)}
    </ul>
  </section>
}

function summary(item: ResourceSummary) {
  const parts = [item.status, item.ready ? `${item.ready.ready}/${item.ready.total} ready` : undefined, item.restarts === undefined ? undefined : `${item.restarts} restarts`, item.createdAt ? `${formatAge(item.createdAt)} old` : undefined].filter(Boolean)
  return parts.join(' · ')
}

function resourceError(code: string, message: string) {
  if (code === 'cluster_forbidden') return 'Permission was denied for this Kubernetes resource.'
  if (code === 'cluster_unavailable') return 'The cluster is unavailable. Refresh to try again.'
  if (code === 'cluster_throttled') return 'The cluster is busy. Wait before refreshing.'
  return message
}

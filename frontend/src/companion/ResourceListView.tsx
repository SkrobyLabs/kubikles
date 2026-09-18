import type { ReadState } from './readController'
import type { ResourceSummary } from './types'
import { formatAge } from '../utils/formatting'

type Props = {
  state: ReadState
  items: ResourceSummary[]
  onSearch: (search: string) => void
  onRefresh: () => void
  onOpen: (item: ResourceSummary) => void
}

export function ResourceListView({ state, items, onSearch, onRefresh, onOpen }: Props) {
  const searching = state.search.trim() !== ''
  return <section className="companion-content" aria-label="Resources">
    <h1 className="companion-list-title">{state.kind?.label || 'Resources'}</h1>
    {!state.context ? <p role="status">Open Context to select a Kubernetes context.</p> : null}
    {state.warnings.map(warning => <p className="companion-warning" role="status" key={warning}>{warning}</p>)}
    <div className="companion-toolbar"><label className="companion-search">Search <input aria-label="Search resources by name" value={state.search} onChange={e => onSearch(e.target.value)} placeholder="Filter by name" /></label><button type="button" onClick={onRefresh}>Refresh</button></div>
    {state.phase === 'loading' || state.phase === 'refreshing' ? <p role="status">{state.phase === 'refreshing' ? 'Refreshing resources…' : 'Loading resources…'} {items.length ? `${items.length} fetched; more resources may arrive.` : ''}</p> : null}
    {searching && !state.complete ? <p role="status">Search covers fetched resources; results are incomplete until loading finishes.</p> : null}
    {state.error ? <p className="companion-error" role="alert">{resourceError(state.error.code, state.error.message)} <small>({state.error.code})</small></p> : null}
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

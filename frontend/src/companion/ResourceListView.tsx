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
  const loading = state.phase === 'loading' || state.phase === 'refreshing'
  return <section className="companion-content" aria-label="Resources">
    <div className="companion-list-heading">
      <h1 className="companion-list-title">{state.kind?.label || 'Resources'}</h1>
      {state.context && !state.error ? <span role="status">
        {searching ? `${items.length} of ${state.items.length}` : items.length}{!state.complete ? ' loaded' : ''}
      </span> : null}
    </div>
    {!state.context && !state.warnings.length && state.phase !== 'loading' ? <p role="status">Open Context to select a Kubernetes context.</p> : null}
    {state.warnings.map(warning => <p className="companion-warning" role="status" key={warning}>{warning}</p>)}
    <div className="companion-toolbar">
      <label className="companion-search">
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" />
        </svg>
        <input type="search" aria-label="Search resources by name" disabled={!state.kind} value={state.search} onChange={e => onSearch(e.target.value)}
          autoCapitalize="off" autoComplete="off" spellCheck={false} placeholder="Filter by name" />
      </label>
      <button type="button" onClick={onRefresh} disabled={loading} aria-label="Refresh" aria-busy={loading}>
        {state.phase === 'refreshing' ? 'Updating…' : 'Refresh'}
      </button>
    </div>
    {state.phase === 'loading' ? <p role="status">Loading resources…</p> : null}
    {searching && !state.complete ? <p role="status">Search covers only the resources loaded so far.</p> : null}
    {state.error ? <div className="companion-error" role="alert">
      {resourceError(state.error.code, state.error.message)} <small>({state.error.code})</small>
    </div> : null}
    {!state.error && state.kind && state.phase === 'complete' && !items.length ? <div className="companion-empty">
      <p role="status">{searching ? 'No names match this filter.' : 'No resources match this scope.'}</p>
      {searching ? <button type="button" onClick={() => onSearch('')}>Clear filter</button> : null}
    </div> : null}
    <ul className="companion-resource-list">
      {items.map(item => <li key={`${item.identity.uid}/${item.identity.name}`}>
        <button type="button" onClick={() => onOpen(item)}>
          <strong>{item.identity.name}</strong>
          {item.identity.namespace && !state.namespace ? <span className="companion-namespace">{item.identity.namespace}</span> : null}
          <span className="companion-summary">
            {typeof item.status === 'string' && item.status ? <span data-health={health(item)}>{item.status}</span> : null}
            {item.ready ? <span>{item.ready.ready}/{item.ready.total} ready</span> : null}
            {item.restarts !== undefined ? <span>{item.restarts} {item.restarts === 1 ? 'restart' : 'restarts'}</span> : null}
            {item.createdAt && !item.createdAt.startsWith('0001-') ? <span>{formatAge(item.createdAt)} old</span> : null}
          </span>
        </button>
      </li>)}
    </ul>
  </section>
}

// Only use a healthy accent for an explicit positive status. Keep the status
// text and readiness counts visible so colour is never the sole signal.
function health(item: ResourceSummary) {
  if (/^(failed|error|crashloopbackoff|imagepullbackoff|errimagepull|oomkilled)$/i.test(item.status || '')) return 'error'
  if (item.ready && item.ready.ready < item.ready.total && !/^(succeeded|completed)$/i.test(item.status || '')) return 'pending'
  if (/^(running|ready|succeeded|completed|active|bound)$/i.test(item.status || '')) return 'ready'
  return 'neutral'
}

function resourceError(code: string, message: string) {
  if (code === 'cluster_forbidden') return 'Permission was denied for this Kubernetes resource.'
  if (code === 'cluster_unavailable') return 'The cluster is unavailable. Refresh to try again.'
  if (code === 'cluster_throttled') return 'The cluster is busy. Wait before refreshing.'
  return message
}

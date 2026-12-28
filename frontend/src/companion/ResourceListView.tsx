import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { filterResources, type ReadState } from './readController'
import type { ResourceSummary } from './types'
import type { ListMemory, ListPosition } from './navigation'
import { formatAge } from '../utils/formatting'
import { Icon } from './Icon'
import { WindowedList } from './WindowedList'

type Props = {
  state: ReadState
  onSearch: (search: string) => void
  onRefresh: () => void
  onUpdates: () => void
  problems: boolean
  onProblems: (value: boolean) => void
  onOpen: (item: ResourceSummary, memory: ListMemory) => void
  restore?: ListMemory
  onRestored: () => void
}

const rowKey = (item: ResourceSummary) => item.identity.uid || item.identity.namespace + '/' + item.identity.name

function currentPosition(root: HTMLElement | null): ListPosition {
  const top = root?.querySelector('.companion-toolbar')?.getBoundingClientRect().bottom ?? 0
  const row = Array.from(root?.querySelectorAll<HTMLElement>('[data-row-key]') ?? [])
    .find(element => element.getBoundingClientRect().top >= Math.max(0, top))
  return { scroll: window.scrollY, anchor: row?.dataset.rowKey ?
    { uid: row.dataset.rowKey, top: row.getBoundingClientRect().top } : undefined }
}

function ListFreshness({ state }: { state: ReadState }) {
  const time = state.listUpdatedAt
  if (state.stale) return <span className="phone-freshness" data-stale>Stale</span>
  if (!state.complete || !time) return <span className="phone-freshness">
    {state.phase === 'loading' ? 'Loading…' : state.phase === 'incomplete' ? 'Partial list' : 'Waiting for data'}
  </span>
  return <time className="phone-freshness" dateTime={new Date(time).toISOString()} title="This list refreshes every 15 seconds while visible">
    {state.phase === 'refreshing' ? 'Refreshing…' : 'Updated ' + new Date(time).toLocaleTimeString(undefined, { hourCycle: 'h23' })}
  </time>
}

export const ResourceListView = memo(function ResourceListView({ state, onSearch, onRefresh, onUpdates, onOpen, restore, onRestored, problems, onProblems }: Props) {
  const list = useRef<HTMLElement>(null)
  const positions = useRef<NonNullable<ListMemory['positions']>>({})
  const [returnTo, setReturnTo] = useState<ListMemory>()
  const focusPosition = useRef<ListPosition>()
  const schedule = useRef<number>()
  useEffect(() => () => { if (schedule.current !== undefined) cancelAnimationFrame(schedule.current) }, [])
  const afterRestore = useCallback(() => {
    if (restore) positions.current = { ...restore.positions }
    setReturnTo(undefined)
    onRestored()
  }, [restore, onRestored])
  const open = useCallback<Props['onOpen']>((item, memory) => {
    onOpen(item, { ...memory, positions: { ...positions.current } })
  }, [onOpen])
  const search = state.search
  const searching = search.trim() !== ''
  const loading = state.phase === 'loading' || state.phase === 'refreshing'
  const isPod = state.kind?.group === '' && state.kind.resource === 'pods'
  // Recompute health only when summaries change. A keystroke now only
  // searches cached names and updates the handful of rows in the viewport.
  const unhealthy = useMemo(() => state.items.filter(needsAttention), [state.items])
  const matches = useMemo(() => filterResources(state.items, search), [state.items, search])
  const issues = useMemo(() => filterResources(unhealthy, search), [unhealthy, search])
  const hasHealth = useMemo(() => isPod || problems || state.items.some(item => item.ready || item.status), [isPod, problems, state.items])
  const items = problems ? issues : matches
  const changeFilter = (next: boolean, query = search, fromInput = false) => {
    if (search === query && next === problems) return
    if (schedule.current !== undefined) cancelAnimationFrame(schedule.current)
    if (!searching) {
      const actual = currentPosition(list.current)
      // Focusing a sticky input may move it to clear the phone keyboard.
      const focused = query !== search && focusPosition.current
      positions.current[problems ? 'issues' : 'all'] = focused && Math.abs(focused.scroll - actual.scroll) < 96 ? focused : actual
    }
    focusPosition.current = undefined
    const previous = !query.trim() && positions.current[next ? 'issues' : 'all']
    if (query !== search) onSearch(query)
    else onUpdates()
    if (next !== problems) onProblems(next)
    const position = previous ? { ...previous, search: query, problems: next } : undefined
    // WebKit scrolls the caret into view at the end of an input event.
    // Restore the row once that native scroll has finished.
    if (position && fromInput) schedule.current = requestAnimationFrame(() => setReturnTo(position))
    else setReturnTo(position)
    if (!previous) window.scrollTo(0, 0)
  }
  const memory = restore ?? returnTo
  const completed = state.phase === 'complete' || state.phase === 'incomplete'
  const canRestore = memory && search === memory.search && (completed || items.some(item => rowKey(item) === memory.anchor?.uid))
  return <section ref={list} className="companion-content companion-browser" aria-label="Resources">
    <div className="companion-toolbar">
      <label className="companion-search">
        <Icon name="search" size={19} />
        <input type="search" aria-label="Search resources by name" disabled={!state.kind} value={state.search}
          onFocus={() => { focusPosition.current = currentPosition(list.current) }}
          onBlur={() => { focusPosition.current = undefined }}
          onChange={event => changeFilter(problems, event.target.value, true)}
          autoCapitalize="off" autoComplete="off" spellCheck={false} placeholder={'Search ' + (state.kind?.label || 'resources').toLowerCase()} />
      </label>
      <button type="button" onClick={onRefresh} disabled={loading} aria-label="Refresh" title="Refresh" aria-busy={loading}>
        <Icon name="refresh" />
      </button>
    </div>
    <div className="companion-list-heading">
      <div><h1>{state.kind?.label || 'Resources'}</h1>
        {state.phase === 'refreshing' && !searching ? <span className="sr-only" role="status">Updating resources…</span> : null}
        {state.kind?.group ? <small>{state.kind.group}</small> : null}
      </div>
      {state.kind && <ListFreshness state={state} />}
      {state.kind ? <div className="companion-filters" role="group" aria-label="Filter by health">
        <button type="button" aria-pressed={!problems} onClick={() => changeFilter(false)}>All <span>{matches.length}</span></button>
        {hasHealth ? <button type="button" aria-pressed={problems} data-issues={issues.length > 0}
          onClick={() => changeFilter(true)}>Problems <span>{issues.length}</span></button> : null}
      </div> : null}
    </div>
    {state.updates ? <button type="button" className="companion-updates" onClick={() => { onUpdates(); window.scrollTo(0, 0) }}>
      Show {state.updates.length - state.items.length} new {state.updates.length - state.items.length === 1 ? 'resource' : 'resources'}
    </button> : null}
    {!state.context && !state.warnings.length && !loading ? <p role="status">Open Context to select a Kubernetes context.</p> : null}
    {state.warnings.map(warning => <p className="companion-warning" role="status" key={warning}>{warning}</p>)}
    {state.stale && !state.error ? <p className="companion-warning" role="status">Updating the last complete list. Status may be out of date.</p> : null}
    {state.phase === 'loading' || state.phase === 'incomplete' || searching
      ? <p className="companion-progress" role="status">
        {state.phase === 'refreshing' ? 'Updating… ' : ''}
        {state.items.length || !loading ? (searching ? items.length + ' of ' : '') + state.items.length + (state.complete ? ' resources' : ' loaded') : 'Loading resources…'}
        {searching && !state.complete ? ' Search covers only the resources loaded so far.' : ''}
      </p> : null}
    {state.error ? <div className="companion-error" role="alert">
      {state.stale ? <strong>Showing the last complete list. Status may be out of date.</strong> : null}
      <p>{resourceError(state.error.code, state.error.message)} <small>({state.error.code})</small></p>
      {state.error.retryable ? <button type="button" onClick={onRefresh}>Retry</button> : null}
    </div> : null}
    {!state.error && state.kind && completed && !items.length ? <div className="companion-empty">
      <p role="status">{problems ? 'No problems match this filter.' : searching ? 'No names match this filter.' : 'No resources match this scope.'}</p>
      {searching || problems ? <button type="button" onClick={() => changeFilter(false, '')}>Clear filter</button> : null}
    </div> : null}
    <WindowedList className="companion-resource-list" items={items} rowKey={rowKey} estimate={isPod ? 70 : 64}
      restore={canRestore ? memory : undefined} onRestored={afterRestore}
      render={item => <ResourceRow item={item} namespace={!state.namespace} onOpen={open}
        age={item.createdAt && !item.createdAt.startsWith('0001-') ? formatAge(item.createdAt) : ''}
        problems={problems} search={search} />} />
  </section>
})

const ResourceRow = memo(function ResourceRow({ item, namespace, onOpen, problems, search, age }: {
  item: ResourceSummary; namespace: boolean; onOpen: Props['onOpen']; problems: boolean; search: string; age: string
}) {
  const status = typeof item.status === 'string' && item.status
  const showNamespace = namespace && item.identity.namespace
  return <button type="button" className="companion-resource-row" onClick={event => onOpen(item, {
    search, problems, scroll: window.scrollY, anchor: { uid: rowKey(item), top: event.currentTarget.getBoundingClientRect().top },
  })}>
    <strong>{item.identity.name}</strong>
    {age ? <time dateTime={item.createdAt} aria-label={age + ' old'}>{age.split(' ')[0]}</time> : null}
    {showNamespace || status || item.ready || item.restarts !== undefined ? <span className="companion-summary">
      {status ? <span data-health={health(item)}>{status}</span> : null}
      {item.ready ? <span data-health={!status ? health(item) : undefined}>{item.ready.ready}/{item.ready.total} ready</span> : null}
      {item.restarts !== undefined ? <span className="companion-restarts" data-restarted={!!item.restarts}>
        <Icon name="restart" size={13} /> {item.restarts}<span className="sr-only"> {item.restarts === 1 ? 'restart' : 'restarts'}</span>
      </span> : null}
      {showNamespace ? <span className="companion-namespace">{item.identity.namespace}</span> : null}
    </span> : null}
  </button>
})

// A completed job need not still have ready containers. A restart alone may
// be historical, so never flag a fully ready pod on that basis.
export function health(item: Pick<ResourceSummary, 'status' | 'ready'>) {
  const status = typeof item.status === 'string' ? item.status : ''
  if (/^(failed|error|crashloopbackoff|imagepullbackoff|errimagepull|oomkilled|false)$/i.test(status)) return 'error'
  if (/^(succeeded|completed)$/i.test(status)) return 'ready'
  if (item.ready && item.ready.ready < item.ready.total || /^(pending|waiting|unknown|(?:running, )?not[ -]?ready|unhealthy|degraded)$/i.test(status)) return 'pending'
  if (!status && item.ready && item.ready.total > 0) return 'ready'
  if (/^(running|ready|active|bound|true)$/i.test(status)) return 'ready'
  return 'neutral'
}

export function needsAttention(item: Pick<ResourceSummary, 'status' | 'ready'>) {
  const value = health(item)
  return value === 'error' || value === 'pending'
}

function resourceError(code: string, message: string) {
  if (code === 'cluster_forbidden') return 'Permission was denied for this Kubernetes resource.'
  if (code === 'cluster_unavailable') return 'The cluster is unavailable. Refresh to try again.'
  if (code === 'cluster_throttled') return 'The cluster is busy. Wait before refreshing.'
  return message
}

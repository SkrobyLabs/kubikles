import { useEffect, useState } from 'react'
import type { CompanionAPI } from './api'
import type { NamespaceItem, ReadController, ReadState } from './readController'

type Access = Record<'pods' | 'logs' | 'eviction', 'allowed' | 'denied' | 'unknown'>
type Scope = { context: string; namespace: string }
const permissions = [['pods', 'List pods'], ['logs', 'Read logs'], ['eviction', 'Evict pods']] as const

export function validNamespace(name: string) {
  return name.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(name)
}

function ScopeComparison({ api, current, next }: { api: CompanionAPI; current: Scope; next: Scope }) {
  const [checking, setChecking] = useState(false)
  const [values, setValues] = useState<(Access | undefined)[]>()
  const { context, namespace } = current
  const { context: proposed, namespace: target } = next
  useEffect(() => {
    if (!checking) return
    const abort = new AbortController()
    const read = (query: Scope) => query.context ? api.request<Access>('GET', '/companion/api/v1/scope-access',
      { query, signal: abort.signal }).catch(() => undefined) : undefined
    const first = read({ context, namespace })
    const second = context === proposed && namespace === target ? first : read({ context: proposed, namespace: target })
    void Promise.all([first, second]).then(result => {
      if (!abort.signal.aborted) { setValues(result); setChecking(false) }
    })
    return () => abort.abort()
  }, [checking, api, context, namespace, proposed, target])
  return <>
    <div className="phone-scope-grid">
      {[current, next].map((scope, index) => <section key={index}>
        <h3>{index ? 'Proposed' : 'Current'}</h3>
        <strong>{scope.context || 'Unavailable'}</strong>
        <span>{scope.context ? scope.namespace || 'All namespaces' : 'Choose a context'}</span>
      </section>)}
    </div>
    {values && <div role="status">
      <table className="phone-access">
        <caption className="sr-only">Kubernetes pod permissions</caption>
        <thead><tr><th>Access</th><th>Current</th><th>Proposed</th></tr></thead>
        <tbody>{permissions.map(([key, label]) => <tr key={key}>
          <th scope="row">{label}</th>
          {values.map((access, index) => {
            const grant = access?.[key]
            return <td key={index} data-grant={grant}>{grant === 'allowed' ? 'Allowed' : grant === 'denied' ? 'Denied' : 'Unknown'}</td>
          })}
        </tr>)}</tbody>
      </table>
      <p>Access may vary by object and namespace. Evictions require a fresh review.</p>
    </div>}
    <button type="button" disabled={checking} onClick={() => { setValues(undefined); setChecking(true) }}>
      {checking ? 'Checking access…' : values ? 'Recheck access' : 'Compare pod access'}
    </button>
  </>
}

type PickerProps = {
  state: ReadState
  reads: ReadController
  api: CompanionAPI
  onScope: (context: string, namespace: string) => void
  compact?: boolean
}
export function ScopePicker({ state, reads, api, onScope, compact }: PickerProps) {
  const current = { context: state.context, namespace: reads.preferredNamespace(state.context) }
  const [next, setNext] = useState(current)
  const [manual, setManual] = useState(false)
  const [options, setOptions] = useState<{ context: string; names?: string[] }>()
  const changedContext = current.context !== next.context
  const changed = changedContext || next.namespace !== current.namespace
  const valid = !!next.context && state.contexts.includes(next.context) &&
    (next.namespace ? validNamespace(next.namespace) : !manual)
  const setContext = (context: string) => {
    setManual(false)
    setNext({ context, namespace: reads.preferredNamespace(context) })
  }
  const changeNamespace = (namespace: string) => setNext({ ...next, namespace })
  useEffect(() => {
    if (!changedContext || !next.context) return
    const abort = new AbortController()
    const context = next.context
    setOptions(undefined)
    void api.request<{ namespaces: NamespaceItem[] }>('GET', '/companion/api/v1/namespaces', {
      query: { context }, signal: abort.signal,
    }).then(result => {
      if (!abort.signal.aborted) setOptions({ context, names: result.namespaces.map(item => item.name) })
    }, () => { if (!abort.signal.aborted) setOptions({ context }) })
    return () => abort.abort()
  }, [changedContext, next.context, api])
  const loading = changedContext ? options?.context !== next.context : !!state.discovering
  const namespaces = changedContext ? options?.context === next.context ? options.names ?? [] : [] : state.namespaces
  const manualOnly = !namespaces.length && !loading
  return <div className="companion-selectors phone-scope" data-reviewing={changed || manual}>
    {!compact && <>
      {!state.context && <p role="status">The paired context is unavailable. Select a context to continue.</p>}
      <label>Kubernetes context
        <select aria-label="Kubernetes context" value={next.context} onChange={event => setContext(event.target.value)}>
          <option value="" disabled>Select context</option>
          {state.contexts.map(context => <option key={context}>{context}</option>)}
        </select>
      </label>
    </>}
    {next.context && <>
      <label>Namespace
        <select aria-label="Namespace" value={manual ? '#manual' : next.namespace} onChange={event => {
          setManual(false)
          changeNamespace(event.target.value)
        }}>
          <option value="">All namespaces</option>
          {manual ? <option value="#manual" disabled>Manual entry</option> :
            next.namespace && !namespaces.includes(next.namespace) ? <option>{next.namespace}</option> : null}
          {namespaces.map(namespace => <option key={namespace}>{namespace}</option>)}
        </select>
      </label>
      {loading ? <small role="status">Loading namespaces…</small> : manualOnly && <small>Namespace list unavailable. Enter a known name.</small>}
      {!manual && !manualOnly ? <button className="phone-manual" type="button" onClick={() => setManual(true)}>Enter a namespace manually</button> :
        <input type="text" aria-label="Enter namespace" value={next.namespace} placeholder="Namespace name"
          onChange={event => { setManual(true); changeNamespace(event.target.value) }} autoCapitalize="off" autoComplete="off" spellCheck={false} />}
      {manual && !valid && <small role="status">Use 1–63 lowercase letters, digits or internal hyphens.</small>}
    </>}
    {(!compact || changed || manual) && <>
      {valid && <ScopeComparison key={JSON.stringify([current, next])} api={api} current={current} next={next} />}
      {compact && <button type="button" onClick={() => setContext(current.context)}>Keep current namespace</button>}
      <div className="phone-scope-confirm">
        <small>Only on this phone{(changedContext || !state.kind?.namespaced) && changed ? ' · Opens Pods' : ' · Desktop unchanged'}</small>
        <button type="button" className="companion-primary" disabled={!valid || !changed}
          onClick={() => onScope(next.context, next.namespace)}>
          {changedContext ? 'Use ' + next.context : 'Apply namespace'}
        </button>
      </div>
    </>}
  </div>
}

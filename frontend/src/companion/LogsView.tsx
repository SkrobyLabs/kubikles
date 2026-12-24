import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { LogController, type LogState } from './logController'
import type { CompanionAPI } from './api'
import type { ResourceDetail } from './types'
import type { ViewScope } from './navigation'

type Props = { detail: ResourceDetail; scope: ViewScope; api: CompanionAPI; validateSession: () => Promise<boolean>; onBack: () => void }

// Pin before paint in the browser. Static markup has no scroll geometry.
const useLogLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect

/** Full-screen, plain-text pod log viewer. Work is owned by LogController. */
export function LogsView({ detail, scope, api, validateSession, onBack }: Props) {
  const controller = useMemo(() => new LogController(api, { validateSession }), [api, validateSession])
  const [state, setState] = useState<LogState>(controller.snapshot())
  const viewer = useRef<HTMLPreElement>(null)
  const pinnedTop = useRef<number>()
  const [tail, setTail] = useState(true)
  const [wrap, setWrap] = useState(true)
  useEffect(() => controller.subscribe(setState), [controller])
  useEffect(() => {
    controller.open(detail, scope)
    return () => controller.stop()
  }, [controller, detail, scope])
  useLogLayoutEffect(() => {
    const element = viewer.current
    if (!tail || !element) { pinnedTop.current = undefined; return }
    // A new batch can arrive after the reader scrolls up but before the
    // browser dispatches scroll. Avoid taking them back to the tail.
    if (pinnedTop.current !== undefined && element.scrollTop < pinnedTop.current - 4 &&
        element.scrollTop + element.clientHeight < element.scrollHeight - 4) {
      setTail(false)
      return
    }
    // At the retention limit the line count stays constant as the tail advances.
    element.scrollTop = element.scrollHeight
    pinnedTop.current = element.scrollTop
  }, [state.lines, tail, wrap])
  const containers = detail.pod?.containers || []
  const canRetry = state.container && (state.phase === 'ended' || state.phase === 'error')
  const identity = [detail.identity.name, detail.identity.namespace, detail.identity.context].filter(Boolean).join(' · ')
  return <main className="companion-logs" aria-label="Pod logs">
    <header>
      <button type="button" className="companion-back" aria-label="Back to pod details" onClick={onBack}>Back</button>
      <div><h1>Logs</h1><p title={identity}>{identity}</p></div>
    </header>
    <div className="companion-log-controls">
      <label className="companion-log-container">Container
        <select aria-label="Log container" value={state.container || ''} disabled={!containers.length}
          onChange={event => { setTail(true); controller.select(event.target.value) }}>
          {!containers.length ? <option value="">Unavailable</option> : null}
          {containers.map(container =>
            <option key={`${container.init}/${container.name}`} value={container.name}>{container.name}{container.init ? ' (init)' : ''}</option>)}
        </select>
      </label>
      <div className="companion-log-options">
        <label><input type="checkbox" checked={state.previous} disabled={!state.container}
          onChange={event => { setTail(true); controller.setPrevious(event.target.checked) }} /> Previous container</label>
        <label><input type="checkbox" checked={wrap} onChange={event => setWrap(event.target.checked)} /> Wrap lines</label>
      </div>
      <div className="companion-detail-actions">
        <button type="button" className="companion-primary" disabled={!state.container || state.previous} onClick={() => {
          if (state.following) controller.stop()
          else { setTail(true); controller.start() }
        }}>{state.following ? 'Stop follow' : 'Start follow'}</button>
        <button type="button" disabled={tail} onClick={() => setTail(true)}>Jump to latest</button>
      </div>
    </div>
    {state.message ? <p className={state.phase === 'error' ? 'companion-error' : 'companion-log-message'}
      role={state.phase === 'error' ? 'alert' : 'status'}>{state.message}</p> : null}
    {state.trimmed ? <p className="companion-log-message">{state.trimmed} older lines removed.</p> : null}
    <pre ref={viewer} className="companion-log-output" data-wrap={wrap} tabIndex={0} aria-label="Log output"
      onScroll={event => {
        const element = event.currentTarget
        setTail(element.scrollTop + element.clientHeight >= element.scrollHeight - 4)
      }}>
      {state.lines.length ? state.lines.map(line =>
        <span key={line.id} data-log-id={line.id}>{line.text}{line.truncated ? ' [line truncated]' : ''}{'\n'}</span>)
        : state.phase === 'loading' ? 'Loading logs…' : state.following ? 'Waiting for new lines…' : 'No log lines are available yet.'}
    </pre>
    {canRetry ? <button type="button" onClick={() => {
      setTail(true)
      if (state.container) controller.select(state.container)
    }}>Retry recent history</button> : null}
  </main>
}

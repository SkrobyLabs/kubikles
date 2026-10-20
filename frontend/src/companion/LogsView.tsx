import { useEffect, useMemo, useRef, useState } from 'react'
import { LogController, type LogState } from './logController'
import type { CompanionAPI } from './api'
import type { ResourceDetail } from './types'
import type { ViewScope } from './navigation'

type Props = { detail: ResourceDetail; scope: ViewScope; api: CompanionAPI; validateSession: () => Promise<boolean>; onBack: () => void }

/** Full-screen, plain-text pod log viewer. Work is owned by LogController. */
export function LogsView({ detail, scope, api, validateSession, onBack }: Props) {
  const controller = useMemo(() => new LogController(api, { validateSession }), [api, validateSession])
  const [state, setState] = useState<LogState>(controller.snapshot())
  const viewer = useRef<HTMLPreElement>(null)
  const [tail, setTail] = useState(true)
  useEffect(() => { const unsubscribe = controller.subscribe(setState); return () => unsubscribe() }, [controller])
  useEffect(() => { controller.open(detail, scope); return () => controller.stop() }, [controller, detail, scope])
  useEffect(() => { if (tail && viewer.current) viewer.current.scrollTop = viewer.current.scrollHeight }, [state.lines.length, tail])
  const containers = detail.pod?.containers || []
  return <section className="companion-logs" aria-label="Pod logs">
    <header><button type="button" className="companion-back" aria-label="Back to pod details" onClick={onBack}>Back</button><div><h1>Logs</h1><p>{detail.identity.name} · {detail.identity.namespace} · {detail.identity.context}</p></div></header>
    <label>Container<select aria-label="Log container" value={state.container || ''} onChange={event => controller.select(event.target.value)}>{containers.map(container => <option key={`${container.init}/${container.name}`} value={container.name}>{container.name}{container.init ? ' (init)' : ''}</option>)}</select></label>
    <label><input type="checkbox" checked={state.previous} onChange={event => controller.setPrevious(event.target.checked)} /> Previous container history</label>
    <div className="companion-detail-actions"><button type="button" onClick={() => controller.start()} disabled={!state.container || state.following || state.previous}>Start follow</button><button type="button" onClick={() => controller.stop()} disabled={!state.following}>Stop follow</button><button type="button" onClick={() => { setTail(true); if (viewer.current) viewer.current.scrollTop = viewer.current.scrollHeight }}>Jump to latest</button></div>
    {state.message ? <p className={state.phase === 'error' ? 'companion-error' : 'companion-warning'} role={state.phase === 'error' ? 'alert' : 'status'}>{state.message}</p> : null}
    {state.trimmed ? <p className="companion-warning" role="status">{state.trimmed} older retained lines were trimmed.</p> : null}
    <pre ref={viewer} className="companion-log-output" onScroll={() => { const element = viewer.current; if (element) setTail(element.scrollTop + element.clientHeight >= element.scrollHeight - 4) }}>{state.lines.length ? state.lines.map(line => <span key={line.id} data-log-id={line.id}>{line.text}{line.truncated ? ' [line truncated]' : ''}{'\n'}</span>) : 'No log lines are available yet.'}</pre>
    {state.phase === 'ended' || state.phase === 'error' ? <button type="button" onClick={() => controller.open(detail, scope)}>Retry recent history</button> : null}
  </section>
}

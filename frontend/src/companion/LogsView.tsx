import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { LogController, type LogState, type RetainedLogLine } from './logController'
import { LogLine } from './LogLine'
import { Icon } from './Icon'
import type { CompanionAPI } from './api'
import type { ResourceDetail } from './types'
import type { ViewScope } from './navigation'

type Props = {
  detail: ResourceDetail
  scope: ViewScope
  api: CompanionAPI
  initialContainer?: string
  initialPrevious?: boolean
  initialWrap?: boolean
  onSelection?: (selection: { container?: string; previous: boolean; wrap: boolean }) => void
  pairingNotice?: React.ReactNode
  validateSession: () => Promise<boolean>
  onBack: () => void
}

// Pin before paint in the browser. Static markup has no scroll geometry.
const useLogLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect

// Stable blocks let React skip an unchanged middle of a large history. Keep
// native text selection, copying and horizontal pan across block boundaries.
const LogBlock = memo(function LogBlock({ lines }: { lines: RetainedLogLine[] }) {
  return <span className="companion-log-block">{lines.map(line => <LogLine key={line.id} line={line} />)}</span>
}, (a, b) => a.lines.length === b.lines.length && a.lines[0] === b.lines[0] &&
  a.lines[a.lines.length - 1] === b.lines[b.lines.length - 1])

const LogLines = memo(function LogLines({ lines }: { lines: RetainedLogLine[] }) {
  const blocks = []
  for (let i = 0; i < lines.length;) {
    const id = lines[i].id - 1
    const end = i + 64 - id % 64
    blocks.push(<LogBlock key={Math.floor(id / 64)} lines={lines.slice(i, end)} />)
    i = end
  }
  return <>{blocks}</>
})

function firstVisible(container: Element, top: number) {
  const elements = container.children
  let lo = 0, hi = elements.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (elements[mid].getBoundingClientRect().bottom <= top) lo = mid + 1
    else hi = mid
  }
  return elements.item(lo)
}

export function LogsView({ detail, scope, api, initialContainer, initialPrevious, initialWrap, onSelection, pairingNotice, validateSession, onBack }: Props) {
  const controller = useMemo(() => new LogController(api, { validateSession }), [api, validateSession])
  const [state, setState] = useState<LogState>(controller.snapshot())
  const viewer = useRef<HTMLPreElement>(null)
  const pinnedTop = useRef<number>()
  const anchor = useRef<{ id: string; offset: number }>()
  const [pausedAt, setPausedAt] = useState<number>()
  const [wrap, setWrap] = useState(initialWrap ?? true)
  const [options, setOptions] = useState(false)
  const tail = pausedAt === undefined
  const lastId = state.lines[state.lines.length - 1]?.id || 0
  const newCount = pausedAt !== undefined ? Math.max(0, lastId - pausedAt) : 0
  const latest = () => { anchor.current = undefined; pinnedTop.current = undefined; setPausedAt(undefined) }

  useEffect(() => controller.subscribe(setState), [controller])
  useEffect(() => {
    controller.open(detail, scope, initialContainer, initialPrevious)
    return () => controller.stop()
  }, [controller, detail, initialContainer, initialPrevious, scope])

  useEffect(() => {
    if (state.container && scope.isCurrent()) onSelection?.({ container: state.container, previous: state.previous, wrap })
  }, [state.container, state.previous, wrap, scope, onSelection])

  // An orientation change, keyboard or options panel can resize the output
  // without any new lines arriving. Keep the tail pinned only while following it.
  useLogLayoutEffect(() => {
    const element = viewer.current
    if (!element || !tail || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (pinnedTop.current !== undefined && element.scrollTop < pinnedTop.current - 4) return
      element.scrollTop = element.scrollHeight
      pinnedTop.current = element.scrollTop
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [tail])

  const rememberLine = (element: HTMLPreElement) => {
    const top = element.getBoundingClientRect().top
    const block = firstVisible(element, top)
    const line = block && firstVisible(block, top)
    const id = line?.getAttribute('data-log-id')
    if (id && line) anchor.current = { id, offset: line.getBoundingClientRect().top - top }
    setPausedAt(value => value ?? lastId)
  }

  useLogLayoutEffect(() => {
    const element = viewer.current
    if (!element) return
    if (!tail) {
      pinnedTop.current = undefined
      const saved = anchor.current
      if (saved) {
        const line = element.querySelector('[data-log-id="' + saved.id + '"]')
        if (line) element.scrollTop += line.getBoundingClientRect().top - element.getBoundingClientRect().top - saved.offset
        else { element.scrollTop = 0; rememberLine(element) }
      }
      return
    }
    // A batch can arrive before the scroll event. Respect a reader moving up.
    if (pinnedTop.current !== undefined && element.scrollTop < pinnedTop.current - 4 &&
        element.scrollTop + element.clientHeight < element.scrollHeight - 4) {
      rememberLine(element)
      return
    }
    element.scrollTop = element.scrollHeight
    pinnedTop.current = element.scrollTop
  }, [state.lines, tail, wrap, options, state.message])

  const containers = detail.pod?.containers || []
  const canRetry = state.container && (state.phase === 'ended' || state.phase === 'error')
  const identity = [detail.identity.name, detail.identity.namespace, detail.identity.context].filter(Boolean).join(' · ')
  const source = state.following ? 'Live' : state.previous ? 'Previous' : state.phase === 'ended' ? 'Ended' : 'History'
  return <main className="companion-logs" aria-label="Pod logs">
    {pairingNotice}
    <header>
      <button type="button" className="companion-back" aria-label="Back to pod details" onClick={onBack}><Icon name="back" /></button>
      <div><h1>Logs</h1><p title={identity}>{identity}</p></div>
      <span className="phone-log-source" data-live={state.following}>{source}</span>
    </header>
    <div className="companion-log-controls">
      <select aria-label="Log container" value={state.container || ''} disabled={!containers.length}
        onChange={event => { latest(); controller.select(event.target.value) }}>
        {!state.container ? <option value="" disabled>Unavailable</option> : null}
        {containers.map(container =>
          <option key={String(container.init) + '/' + container.name} value={container.name}>{container.name}{container.init ? ' (init)' : ''}</option>)}
      </select>
      <button type="button" aria-expanded={options} aria-controls="log-options" onClick={() => setOptions(open => !open)}>
        <Icon name="settings" size={17} /> Options
      </button>
    </div>
    <div id="log-options" className="companion-log-options" hidden={!options}>
      <p>{identity}</p>
      <label><input type="checkbox" checked={state.previous} disabled={!state.container}
        onChange={event => { latest(); controller.setPrevious(event.target.checked) }} /> Previous container</label>
      <label><input type="checkbox" checked={wrap} onChange={event => setWrap(event.target.checked)} /> Wrap lines</label>
    </div>
    <pre ref={viewer} className="companion-log-output" data-wrap={wrap} tabIndex={0} aria-label="Log output"
      onKeyDown={event => {
        if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        if (event.key === 'End') {
          event.preventDefault()
          latest()
          event.currentTarget.scrollTop = event.currentTarget.scrollHeight
          pinnedTop.current = event.currentTarget.scrollTop
        } else if (event.key === 'Home') {
          event.preventDefault()
          event.currentTarget.scrollTop = 0
          if (event.currentTarget.scrollHeight > event.currentTarget.clientHeight + 4) rememberLine(event.currentTarget)
        }
      }}
      onClickCapture={event => {
        // Hold the reader's place instead of jumping past the newly revealed text.
        if (event.target instanceof HTMLButtonElement && event.target.getAttribute('aria-expanded') === 'false') {
          rememberLine(event.currentTarget)
        }
      }}
      onScroll={event => {
        const element = event.currentTarget
        if (element.scrollTop + element.clientHeight >= element.scrollHeight - 4) {
          latest()
          pinnedTop.current = element.scrollTop
        } else if (!tail || pinnedTop.current === undefined || element.scrollTop < pinnedTop.current - 4) {
          // A queued scroll event may arrive after a new batch or a resize
          // changed the end offset. Only scrolling up pauses a pinned viewer.
          rememberLine(element)
        }
      }}>
      {state.lines.length ? <LogLines lines={state.lines} />
        : state.phase === 'loading' ? 'Loading logs…' : state.following ? 'Waiting for new lines…' : 'No log lines are available yet.'}
    </pre>
    {state.message || state.trimmed ? <div className="companion-log-feedback">
      {state.message ? <p className={state.phase === 'error' ? 'companion-error' : 'companion-log-message'}
        role={state.phase === 'error' ? 'alert' : 'status'}>{state.message}</p> : null}
      {state.trimmed ? <p className="companion-log-message">{state.trimmed} older lines removed.</p> : null}
      {canRetry ? <button type="button" onClick={() => {
        latest()
        if (state.container) controller.select(state.container)
      }}>Retry recent history</button> : null}
    </div> : null}
    <footer>
      <div className="companion-log-state">
        <strong data-paused={!tail} role="status">{tail ? state.phase === 'loading' ? 'Loading…' : 'At latest' : state.following ? 'Scroll paused' : 'Reading'}</strong>
        <small>{state.lines.length} {state.lines.length === 1 ? 'line' : 'lines'}</small>
      </div>
      <button type="button" className="phone-jump" aria-label="Jump to latest" aria-describedby="phone-new-lines"
        disabled={tail} hidden={tail} onClick={() => { latest(); viewer.current?.focus({ preventScroll: true }) }}>
        <Icon name="down" size={17} /><span id="phone-new-lines">{newCount ? newCount + ' new' : 'Latest'}</span>
      </button>
      <button type="button" className="companion-primary" disabled={!state.container || state.previous} onClick={() => {
        if (state.following) controller.stop()
        else { latest(); controller.start() }
      }}>{state.following ? 'Stop follow' : 'Start follow'}</button>
    </footer>
  </main>
}

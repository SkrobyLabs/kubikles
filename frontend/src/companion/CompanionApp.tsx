import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CompanionAPI } from './api'
import { ResourceDetailView } from './PodDetailView'
import { ReadController, type ReadState } from './readController'
import { ResourceListView } from './ResourceListView'
import { NavigationButtons, NavigationPanel, type NavigationPanelName } from './NavigationPanel'
import { LogsView } from './LogsView'
import { clampRestoredScroll, CompanionHistory, listFallback, parseRoute, routeFromIdentity, routeURL, ScopeManager, type CompanionRoute, type HistoryMemory, type ListMemory, type ViewScope } from './navigation'
import { SessionController, type SessionState } from './sessionController'
import type { ActionOutcome, ResourceIdentity, ResourceSummary } from './types'

const rootURL = () => '/companion/'
const browserEvents = () => new EventSource('/companion/api/v1/events')
type ActionNotice = { message: string; sessionGeneration: number; identity: ResourceIdentity; requestId?: string; outcome?: ActionOutcome }

export function actionNoticeMatches(notice: ActionNotice | undefined, sessionGeneration: number, identity: ResourceIdentity | undefined) {
  return !!notice && !!identity && notice.sessionGeneration === sessionGeneration && notice.identity.context === identity.context && notice.identity.group === identity.group && notice.identity.version === identity.version && notice.identity.resource === identity.resource && notice.identity.namespace === identity.namespace && notice.identity.name === identity.name && notice.identity.uid === identity.uid
}

export function actionUncertaintyNotice(sessionGeneration: number, identity: ResourceIdentity): ActionNotice {
  return { message: 'Outcome unknown; refresh before deciding whether to try again.', sessionGeneration, identity }
}

export default function CompanionApp() {
  const scope = useMemo(() => new ScopeManager(), [])
  const history = useMemo(() => new CompanionHistory(window.history), [])
  const api = useMemo(() => new CompanionAPI(), [])
  const reads = useMemo(() => new ReadController(api), [api])
  const [panel, setPanel] = useState<NavigationPanelName | undefined>()
  const [detailName, setDetailName] = useState<string | undefined>()
  const [detailUID, setDetailUID] = useState<string | undefined>()
  const [logsOpen, setLogsOpen] = useState(false)
  const [scopeNonce, setScopeNonce] = useState(0)
  const navigationRequest = useRef(0)
  const [restoreScroll, setRestoreScroll] = useState<number | undefined>()
  const header = useRef<HTMLElement>(null)
  const [actionNotices, setActionNotices] = useState<ActionNotice[]>([])
  const [actionBusy, setActionBusy] = useState(false)
  const actionResult = useRef<HTMLElement>(null)
  const revealAction = useRef<{ notice: ActionNotice; navigation: number }>()
  const session = useMemo(() => new SessionController({
    api, hash: () => window.location.hash,
    replaceURL: () => window.history.replaceState({ entryKey: crypto.randomUUID() }, '', rootURL()),
    storage: window.sessionStorage, eventSource: browserEvents,
    onClear: () => {
      navigationRequest.current++
      scope.invalidate()
      reads.clear()
      setPanel(undefined)
      setActionNotices([])
      revealAction.current = undefined
      setActionBusy(false)
      setDetailName(undefined)
      setDetailUID(undefined)
      setLogsOpen(false)
      setRestoreScroll(undefined)
    },
  }), [api, reads, scope])
  const validateLogSession = useCallback(() => session.validateSession(true), [session])
  const [sessionState, setSessionState] = useState<SessionState>(session.snapshot())
  const [readState, setReadState] = useState<ReadState>(reads.snapshot())
  const initializedGeneration = useRef(-1)
  const routedGeneration = useRef(-1)

  useEffect(() => {
    const previousRestoration = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    const unsubSession = session.subscribe(setSessionState)
    const unsubRead = reads.subscribe(setReadState)
    const onHashChange = () => {
      if (window.location.hash.startsWith('#pair=')) void session.bootstrap()
    }
    window.addEventListener('hashchange', onHashChange)
    void session.bootstrap()
    return () => {
      window.history.scrollRestoration = previousRestoration
      window.removeEventListener('hashchange', onHashChange)
      unsubSession()
      unsubRead()
      session.dispose()
      reads.dispose()
    }
  }, [reads, session])
  useEffect(() => {
    if (sessionState.phase === 'authenticated' && sessionState.connected && initializedGeneration.current !== sessionState.generation) {
      initializedGeneration.current = sessionState.generation
      void reads.initialize(sessionState.session?.initialContext || '')
    }
  }, [reads, sessionState.phase, sessionState.connected, sessionState.generation, sessionState.session?.initialContext])
  // SessionController invokes onClear for logout, revoke, and a new session.
  // A temporary disconnect/suspension uses the same session generation and
  // must retain action evidence so recovery remains a GET-only operation.
  useEffect(() => {
    if (sessionState.phase !== 'authenticated' || !sessionState.connected || !readState.kinds.length || routedGeneration.current === sessionState.generation) return
    routedGeneration.current = sessionState.generation
    const route = parseRoute(window.location.search, readState.kinds)
    if (route?.view === 'list') void reads.loadListRoute(route)
    if (route?.view === 'detail' || route?.view === 'logs') {
      setLogsOpen(route.view === 'logs')
      setDetailName(route.name); setDetailUID(route.uid)
      void reads.loadDetailRoute(route)
    }
  }, [readState.kinds, reads, sessionState.connected, sessionState.generation, sessionState.phase])
  useEffect(() => {
    const onVisible = (event: Event) => {
      if (event.type === 'pageshow' && !(event as PageTransitionEvent).persisted && document.visibilityState === 'visible' &&
          session.snapshot().phase !== 'reconnecting') return
      const request = ++navigationRequest.current
      if (document.visibilityState !== 'visible') {
        reads.cancel()
        scope.invalidate()
        setScopeNonce(value => value + 1)
        session.suspend()
        return
      }
      void session.resume().then(ok => {
        if (!ok || request !== navigationRequest.current) return
        if (detailName) void reads.loadDetail(detailName, detailUID)
        else void reads.refresh()
      })
    }
    const onPop = () => {
      // Pairing fragments are consumed by hashchange, not resource navigation.
      if (window.location.hash.startsWith('#pair=')) return
      const request = ++navigationRequest.current
      setPanel(undefined)
      setRestoreScroll(undefined)
      const route = routeFromLocation(readState.kinds)
      const memory = history.restore(window.history.state)
      if (!route || route.view === 'list') {
        scope.invalidate()
        setScopeNonce(value => value + 1)
        setLogsOpen(false)
        setDetailName(undefined); setDetailUID(undefined)
        void restoreListAfterPop(route, memory,
          async () => await session.resume() && request === navigationRequest.current,
          restored => reads.loadListRoute(restored, memory?.list?.search),
          list => { if (request === navigationRequest.current) setRestoreScroll(list?.scroll ?? 0) })

        return
      }
      scope.invalidate()
      setScopeNonce(value => value + 1)
      setLogsOpen(route.view === 'logs')
      setDetailName(route.name); setDetailUID(route.uid)
      void session.resume().then(ok => { if (ok && request === navigationRequest.current) void reads.loadDetailRoute(route) })
    }
    window.addEventListener('pageshow', onVisible); document.addEventListener('visibilitychange', onVisible); window.addEventListener('popstate', onPop)
    return () => { window.removeEventListener('pageshow', onVisible); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('popstate', onPop) }
  }, [detailName, detailUID, history, readState.kinds, reads, scope, session])
  useEffect(() => {
    if (detailName) window.scrollTo(0, 0)
  }, [detailName, detailUID, logsOpen])
  useEffect(() => {
    if (detailName || restoreScroll === undefined || readState.phase !== 'complete') return
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
    window.scrollTo(0, clampRestoredScroll(restoreScroll, max))
    setRestoreScroll(undefined)
  }, [detailName, readState.phase, readState.items.length, restoreScroll])
  useEffect(() => { reads.startPolling(document.visibilityState === 'visible' && sessionState.phase === 'authenticated' && sessionState.connected, !detailName && !logsOpen); return () => reads.stopPolling() }, [detailName, logsOpen, reads, sessionState.connected, sessionState.phase])
  useEffect(() => { reads.startDetailPolling(document.visibilityState === 'visible' && sessionState.phase === 'authenticated' && sessionState.connected, Boolean(detailName && !logsOpen && !actionBusy)); return () => reads.stopDetailPolling() }, [actionBusy, detailName, logsOpen, reads, sessionState.connected, sessionState.phase])

  const open = (item: ResourceSummary) => {
    navigationRequest.current++
    const route = routeFromIdentity(item.identity)
    history.openDetail(route, { ...listFallback(route), namespace: readState.namespace }, { search: readState.search, scroll: window.scrollY })
    setRestoreScroll(undefined)
    setLogsOpen(false)
    setDetailName(item.identity.name)
    setDetailUID(item.identity.uid)
    setPanel(undefined)
    scope.invalidate()
    setScopeNonce(value => value + 1)
    void reads.loadDetailRoute(route)
  }
  const back = () => {
    navigationRequest.current++
    scope.invalidate()
    const current = detail ? routeFromIdentity(detail.identity) : parseRoute(window.location.search, readState.kinds)
    const fallback = current ? listFallback(current) : undefined
    if (window.history.state?.route) {
      history.screenBack(fallback || { view: 'list', context: '', group: '', version: '', resource: '', namespace: '' })
    } else {
      setScopeNonce(value => value + 1)
      setLogsOpen(false)
      setDetailName(undefined)
      setDetailUID(undefined)
      window.history.replaceState({}, '', fallback ? routeURL(fallback) : rootURL())
      window.scrollTo(0, 0)
      if (fallback) void reads.loadListRoute(fallback)
      else void reads.refresh()
    }
  }
  const detail = readState.detail
  const viewScope = useMemo<ViewScope | undefined>(() => detail ? scope.replace(sessionState.generation, detail.identity) : undefined, [detail?.identity.uid, detail?.identity.resourceVersion, scope, scopeNonce, sessionState.generation])
  const allowed = sessionState.phase === 'authenticated' && sessionState.connected
  const matchingActionNotice = actionNotices.find(notice => actionNoticeMatches(notice, sessionState.generation, detail?.identity))
  const rememberAction = (notice: ActionNotice) => {
    if (notice.requestId && viewScope?.isCurrent()) revealAction.current = { notice, navigation: navigationRequest.current }
    setActionNotices(current => [...current.filter(value => !actionNoticeMatches(value, notice.sessionGeneration, notice.identity)), notice].slice(-20))
  }
  // A submission refresh temporarily removes the detail. Reveal the result
  // once it returns, never on Back or when a later poll updates its health.
  useEffect(() => {
    const pending = revealAction.current
    if (!pending || pending.notice !== matchingActionNotice) return
    revealAction.current = undefined
    const result = actionResult.current
    if (pending.navigation !== navigationRequest.current || !result || result.closest('[inert]')) return
    result.focus({ preventScroll: true })
    result.scrollIntoView({ block: 'start' })
  }, [matchingActionNotice])

  const changeSelection = (load: () => Promise<void>, clearActionResults = false) => {
    scope.invalidate(); setScopeNonce(value => value + 1)
    navigationRequest.current++
    if (clearActionResults) setActionNotices([])
    setLogsOpen(false); setDetailName(undefined); setDetailUID(undefined)
    setPanel(undefined); setRestoreScroll(undefined)
    window.history.replaceState({}, '', rootURL())
    window.scrollTo(0, 0)
    void load()
  }

  const closePanel = () => {
    header.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.focus({ preventScroll: true })
    setPanel(undefined)
  }
  const refreshDetail = () => {
    scope.invalidate()
    setScopeNonce(value => value + 1)
    if (detailName) void reads.loadDetail(detailName, detailUID)
  }
  if (!allowed) return <Gate state={sessionState} onRetry={() => void (sessionState.phase === 'logoutPending' ? session.retryLogout() : session.bootstrap())} />
  if (logsOpen && detail && viewScope) {
    return <LogsView detail={detail} scope={viewScope} api={api} validateSession={validateLogSession} onBack={() => {
      navigationRequest.current++
      scope.invalidate()
      const route = routeFromIdentity(detail.identity)
      if (window.history.state?.route) history.screenBack(route)
      else {
        setScopeNonce(value => value + 1)
        setLogsOpen(false)
        window.history.replaceState({}, '', routeURL(route))
        void reads.loadDetail(detail.identity.name, detail.identity.uid)
      }
    }} />
  }

  const location = [
    readState.context || 'Choose a context', readState.kind?.label,
    readState.kind?.namespaced ? readState.namespace || 'All namespaces' : '',
  ].filter(Boolean).join(' · ')
  return <main className="companion-app">
    <header className="companion-header" ref={header} onKeyDown={event => {
      if (panel && event.key === 'Escape') { event.preventDefault(); closePanel() }
    }}>
      <div className="companion-location">
        <BrandMark />
        <div><strong>Kubikles</strong><small title={location}>{location}</small></div>
      </div>
      <NavigationButtons active={panel} onSelect={next => setPanel(current => current === next ? undefined : next)} />
      {panel ? <>
        <button type="button" tabIndex={-1} className="companion-scrim" aria-label="Dismiss navigation" onClick={closePanel} />
        <NavigationPanel key={panel} panel={panel} state={readState} onClose={closePanel}
          onContext={context => changeSelection(() => reads.selectContext(context), true)}
          onNamespace={namespace => changeSelection(() => reads.selectNamespace(namespace))}
          onKind={kind => changeSelection(() => reads.selectKind(kind))}
          onLogout={() => void session.logout()} />
      </> : null}
    </header>
    <div ref={node => { if (node) node.inert = !!panel }}>
      {detailName ? <section className="companion-content">
        <button type="button" className="companion-back" aria-label="Back to resource list" onClick={back}>Back</button>
        <h1>{detail?.identity.name || detailName}</h1>
        {matchingActionNotice && !matchingActionNotice.requestId ? <p className="companion-warning" role="status">{matchingActionNotice.message}</p> : null}
        {readState.error ? <div className="companion-error" role="alert">
          <p>{readState.error.code === 'stale_resource' ? 'This resource was replaced. It was not opened.' : readState.error.message}</p>
          {readState.error.retryable ? <button type="button" onClick={refreshDetail}>Retry details</button> : null}
        </div> : null}
        {detail && viewScope ? <ResourceDetailView detail={detail} scope={viewScope} api={api} events={readState.events}
          actionResult={matchingActionNotice?.requestId ? {
            resultRef: actionResult, requestId: matchingActionNotice.requestId, message: matchingActionNotice.message,
            outcome: matchingActionNotice.outcome, identity: matchingActionNotice.identity,
          } : undefined}
          onOpenLogs={() => {
            navigationRequest.current++
            const route = routeFromIdentity(detail.identity, 'logs')
            window.history.pushState({ route }, '', routeURL(route))
            setLogsOpen(true)
            setScopeNonce(value => value + 1)
          }}
          onRefresh={refreshDetail}
          onActionTerminal={message => rememberAction({ message, sessionGeneration: sessionState.generation, identity: detail.identity })}
          onActionUncertain={() => rememberAction(actionUncertaintyNotice(sessionState.generation, detail.identity))}
          onActionOutcome={outcome => rememberAction({
            message: outcome.message, sessionGeneration: sessionState.generation, identity: outcome.identity, requestId: outcome.requestId, outcome,
          })}
          onActionUnknown={(requestId, identity) => rememberAction({
            message: 'Outcome unknown; check the recorded outcome before deciding whether to try again.',
            sessionGeneration: sessionState.generation, identity, requestId,
          })}
          onActionBusyChange={setActionBusy} /> : readState.phase === 'loading' ? <p role="status">Loading resource…</p> : null}
      </section> : <ResourceListView state={readState} items={reads.filteredItems} onSearch={search => reads.setSearch(search)}
        onRefresh={() => void reads.refresh()} onOpen={open} />}
    </div>
  </main>
}

export function Gate({ state, onRetry }: { state: SessionState; onRetry: () => void }) {
  const ready = state.gate === 'ready'
  const needsInvitation = state.gate === 'ended' || state.gate === 'invitation' || state.gate === 'signedOut'
  const canRetry = state.phase === 'reconnecting' || state.phase === 'logoutPending' || state.gate === 'unreachable'
  const isError = state.phase === 'unauthenticated' && !ready && state.gate !== 'signedOut'
  return <main className="companion-gate">
    <div className="companion-brand"><BrandMark /><h1>Kubikles Companion</h1></div>
    <p className="companion-gate-status" role={isError ? 'alert' : 'status'}>
      {state.message || (state.phase === 'pairing' ? 'Pairing this phone…' : 'Checking your companion session…')}
    </p>
    {ready ? <>
      <ol className="companion-pair-steps">
        <li>On your computer, choose <strong>It opened without a warning</strong> if the browser showed no security warning.</li>
        <li>Select <strong>Create invitation</strong> in Kubikles.</li>
        <li>Scan the <strong>new QR code</strong> with this phone to pair.</li>
      </ol>
      <p className="companion-warning">Saw a certificate warning? Stop here and check the certificate in Link phone.</p>
    </> : null}
    {needsInvitation ? <p className="companion-pair-help">On your computer, open <strong>Link phone → Pair phone</strong>. Scan a new invitation with this phone.</p> : null}
    {canRetry ? <button type="button" className="companion-primary" onClick={onRetry}>{state.phase === 'logoutPending' ? 'Retry logout' : 'Retry'}</button> : null}
  </main>
}

function BrandMark() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
    <path d="M12 2 21 7v10l-9 5-9-5V7L12 2Zm0 20V12M3 7l9 5 9-5" />
  </svg>
}

function routeFromLocation(kinds: ReadState['kinds']): CompanionRoute { return parseRoute(window.location.search, kinds) || { view: 'list', context: '', group: '', version: '', resource: '', namespace: '' } }

export async function restoreListAfterPop(
  route: CompanionRoute,
  memory: HistoryMemory | undefined,
  resume: () => Promise<boolean>,
  loadListRoute: (route: CompanionRoute) => Promise<void>,
  restore: (list: ListMemory | undefined) => void,
) {
  if (!await resume()) return
  await loadListRoute(route)
  restore(memory?.list)
}

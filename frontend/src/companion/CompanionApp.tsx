import { useEffect, useMemo, useRef, useState } from 'react'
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
  const [actionNotices, setActionNotices] = useState<ActionNotice[]>([])
  const [actionBusy, setActionBusy] = useState(false)
  const session = useMemo(() => new SessionController({ api, hash: () => window.location.hash, replaceURL: () => window.history.replaceState({ entryKey: crypto.randomUUID() }, '', rootURL()), storage: window.sessionStorage, eventSource: browserEvents, onClear: () => { setActionNotices([]); setActionBusy(false); reads.clear(); scope.invalidate() } }), [api, reads, scope])
  const [sessionState, setSessionState] = useState<SessionState>(session.snapshot())
  const [readState, setReadState] = useState<ReadState>(reads.snapshot())
  const [panel, setPanel] = useState<NavigationPanelName | undefined>()
  const [detailName, setDetailName] = useState<string | undefined>()
  const [detailUID, setDetailUID] = useState<string | undefined>()
  const [logsOpen, setLogsOpen] = useState(false)
  const [scopeNonce, setScopeNonce] = useState(0)
  const scroll = useRef(0)
  const [restoreScroll, setRestoreScroll] = useState<number | undefined>()
  const initializedGeneration = useRef(-1)
  const routedGeneration = useRef(-1)

  useEffect(() => {
    const unsubSession = session.subscribe(setSessionState)
    const unsubRead = reads.subscribe(setReadState)
    const onHashChange = () => {
      if (window.location.hash.startsWith('#pair=')) void session.bootstrap()
    }
    window.addEventListener('hashchange', onHashChange)
    void session.bootstrap()
    return () => { window.removeEventListener('hashchange', onHashChange); unsubSession(); unsubRead(); session.dispose(); reads.dispose() }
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
    if (route?.view === 'detail' || route?.view === 'logs') {
      setLogsOpen(route.view === 'logs')
      setDetailName(route.name); setDetailUID(route.uid)
      void reads.loadDetailRoute(route)
    }
  }, [readState.kinds, reads, sessionState.connected, sessionState.generation, sessionState.phase])
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') { reads.cancel(); scope.invalidate(); setScopeNonce(value => value + 1); session.suspend(); return }
      void session.resume().then(ok => { if (ok) { if (detailName) void reads.loadDetail(detailName, detailUID); else void reads.refresh() } })
    }
    const onPop = () => {
      // Pairing fragments are consumed by hashchange, not resource navigation.
      if (window.location.hash.startsWith('#pair=')) return
      const route = routeFromLocation(readState.kinds)
      const memory = history.restore(window.history.state)
      if (!route || route.view === 'list') {
        scope.invalidate()
        setScopeNonce(value => value + 1)
        setLogsOpen(false)
        setDetailName(undefined); setDetailUID(undefined)
        void restoreListAfterPop(route, memory, () => session.resume(), restored => reads.loadListRoute(restored), list => {
          if (list) { reads.setSearch(list.search); setRestoreScroll(list.scroll) }
        })
        return
      }
      scope.invalidate()
      setScopeNonce(value => value + 1)
      setLogsOpen(route.view === 'logs')
      setDetailName(route.name); setDetailUID(route.uid)
      void session.resume().then(ok => { if (ok) void reads.loadDetailRoute(route) })
    }
    window.addEventListener('pageshow', onVisible); document.addEventListener('visibilitychange', onVisible); window.addEventListener('popstate', onPop)
    return () => { window.removeEventListener('pageshow', onVisible); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('popstate', onPop) }
  }, [detailName, detailUID, history, readState.kinds, reads, scope, session])
  useEffect(() => {
    if (detailName || restoreScroll === undefined || readState.phase !== 'complete') return
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
    window.scrollTo(0, clampRestoredScroll(restoreScroll, max))
    setRestoreScroll(undefined)
  }, [detailName, readState.phase, readState.items.length, restoreScroll])
  useEffect(() => { reads.startPolling(document.visibilityState === 'visible' && sessionState.phase === 'authenticated' && sessionState.connected, !detailName && !logsOpen); return () => reads.stopPolling() }, [detailName, logsOpen, reads, sessionState.connected, sessionState.phase])
  useEffect(() => { reads.startDetailPolling(document.visibilityState === 'visible' && sessionState.phase === 'authenticated' && sessionState.connected, Boolean(detailName && !logsOpen && !actionBusy)); return () => reads.stopDetailPolling() }, [actionBusy, detailName, logsOpen, reads, sessionState.connected, sessionState.phase])

  const open = (item: ResourceSummary) => {
    scroll.current = window.scrollY
    const route: CompanionRoute = { view: 'detail', context: item.identity.context, group: item.identity.group, version: item.identity.version, resource: item.identity.resource, namespace: item.identity.namespace, name: item.identity.name, uid: item.identity.uid }
    history.openDetail(route, { ...listFallback(route), namespace: readState.namespace }, { search: readState.search, scroll: scroll.current })
    setLogsOpen(false); setDetailName(item.identity.name); setDetailUID(item.identity.uid); setPanel(undefined); scope.invalidate(); setScopeNonce(value => value + 1); void reads.loadDetailRoute(route)
  }
  const back = () => {
    scope.invalidate()
    setScopeNonce(value => value + 1)
    setLogsOpen(false)
    setDetailName(undefined); setDetailUID(undefined)
    const fallback = detail ? listFallback({ view: 'detail', context: detail.identity.context, group: detail.identity.group, version: detail.identity.version, resource: detail.identity.resource, namespace: detail.identity.namespace, name: detail.identity.name, uid: detail.identity.uid }) : undefined
    if (window.history.state?.route) history.screenBack(fallback || { view: 'list', context: '', group: '', version: '', resource: '', namespace: '' })
    else window.history.replaceState({}, '', fallback ? routeURL(fallback) : rootURL())
  }
  const detail = readState.detail
  const viewScope = useMemo<ViewScope | undefined>(() => detail ? scope.replace(sessionState.generation, detail.identity) : undefined, [detail?.identity.uid, detail?.identity.resourceVersion, scope, scopeNonce, sessionState.generation])
  const allowed = sessionState.phase === 'authenticated' && sessionState.connected
  const matchingActionNotice = actionNotices.find(notice => actionNoticeMatches(notice, sessionState.generation, detail?.identity))
  const rememberAction = (notice: ActionNotice) => setActionNotices(current => [...current.filter(value => !actionNoticeMatches(value, notice.sessionGeneration, notice.identity)), notice].slice(-20))

  const changeSelection = (load: () => Promise<void>, clearActionResults = false) => {
    scope.invalidate(); setScopeNonce(value => value + 1)
    if (clearActionResults) setActionNotices([])
    setLogsOpen(false); setDetailName(undefined); setDetailUID(undefined)
    setPanel(undefined); setRestoreScroll(undefined)
    window.history.replaceState({}, '', rootURL())
    window.scrollTo(0, 0)
    void load()
  }

  if (!allowed) return <Gate state={sessionState} onRetry={() => void (sessionState.phase === 'logoutPending' ? session.retryLogout() : session.bootstrap())} />
  if (logsOpen && detail && viewScope) return <LogsView detail={detail} scope={viewScope} api={api} validateSession={() => session.validateSession(true)} onBack={() => {
    scope.invalidate(); setScopeNonce(value => value + 1); setLogsOpen(false)
    const route = routeFromIdentity(detail.identity)
    if (window.history.state?.route) history.screenBack(route)
    else window.history.replaceState({ route }, '', routeURL(route))
    void reads.loadDetail(detail.identity.name, detail.identity.uid)
  }} />
  return <main className="companion-app">
    <header className="companion-header"><div className="companion-location"><strong>Kubikles</strong><small title={readState.context}>{readState.context || 'Choose a context'} · {readState.kind?.label || 'Resources'}{readState.kind?.namespaced ? ` · ${readState.namespace || 'All namespaces'}` : ''}</small></div><NavigationButtons active={panel} onSelect={next => setPanel(current => current === next ? undefined : next)} /></header>
    {panel ? <NavigationPanel panel={panel} state={readState} onClose={() => setPanel(undefined)} onContext={context => changeSelection(() => reads.selectContext(context), true)} onNamespace={namespace => changeSelection(() => reads.selectNamespace(namespace))} onKind={kind => changeSelection(() => reads.selectKind(kind))} onLogout={() => void session.logout()} /> : null}
    {detailName ? <section className="companion-content"><button type="button" className="companion-back" aria-label="Back to resource list" onClick={back}>Back</button><h1>{detail?.identity.name || detailName}</h1>{matchingActionNotice && !matchingActionNotice.requestId ? <p className="companion-warning" role="status">{matchingActionNotice.message}</p> : null}{readState.error ? <p className="companion-error" role="alert">{readState.error.code === 'stale_resource' ? 'This resource was replaced. It was not opened.' : readState.error.message}</p> : null}{detail && viewScope ? <ResourceDetailView detail={detail} scope={viewScope} api={api} events={readState.events} actionResult={matchingActionNotice?.requestId ? { requestId: matchingActionNotice.requestId, message: matchingActionNotice.message, outcome: matchingActionNotice.outcome, identity: matchingActionNotice.identity } : undefined} onOpenLogs={() => { const route = routeFromIdentity(detail.identity, 'logs'); window.history.pushState({ route }, '', routeURL(route)); setLogsOpen(true); setScopeNonce(value => value + 1) }} onRefresh={() => { scope.invalidate(); setScopeNonce(value => value + 1); void reads.loadDetail(detail.identity.name, detail.identity.uid) }} onActionTerminal={message => rememberAction({ message, sessionGeneration: sessionState.generation, identity: detail.identity })} onActionUncertain={() => rememberAction(actionUncertaintyNotice(sessionState.generation, detail.identity))} onActionOutcome={outcome => rememberAction({ message: outcome.message, sessionGeneration: sessionState.generation, identity: outcome.identity, requestId: outcome.requestId, outcome })} onActionUnknown={(requestId, identity) => rememberAction({ message: 'Outcome unknown; check the recorded outcome before deciding whether to try again.', sessionGeneration: sessionState.generation, identity, requestId })} onActionBusyChange={setActionBusy} /> : readState.phase === 'loading' ? <p role="status">Loading resource…</p> : null}</section> : <ResourceListView state={readState} items={reads.filteredItems} onSearch={search => reads.setSearch(search)} onRefresh={() => void reads.refresh()} onOpen={open} />}
  </main>
}

function Gate({ state, onRetry }: { state: SessionState; onRetry: () => void }) { return <main className="companion-gate"><h1>Kubikles Companion</h1><p role={state.phase === 'unauthenticated' ? 'alert' : 'status'}>{state.message || 'Checking your companion session…'}</p>{state.phase !== 'booting' && state.phase !== 'pairing' ? <button type="button" onClick={onRetry}>Retry</button> : null}</main> }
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

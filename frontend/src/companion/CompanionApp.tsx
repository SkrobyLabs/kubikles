import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReviewedAction } from './oncallController'
import { DetailTrail } from './detailTrail'
import { CompanionAPI } from './api'
import { Icon } from './Icon'
import { PairPhone } from './PairPhone'
import { ConfirmDesktop } from './SessionIdentity'
import { PairingNotice } from './PairingNotice'
import { ReadController, type ReadState } from './readController'
import { kindKey } from './resourceGroups'
import { ResourceListView } from './ResourceListView'
import { NavigationButtons, NavigationPanel, type NavigationPanelName } from './NavigationPanel'
import { CompanionHistory, listFallback, parseRoute, routeFromIdentity, routeURL, ScopeManager, type CompanionRoute, type HistoryMemory, type ListMemory, type ViewScope } from './navigation'
import { SessionController, type SessionState } from './sessionController'
import type { ActionOutcome, ResourceIdentity, ResourceSummary } from './types'

const rootURL = () => '/companion/'
function panelFromHistory(): NavigationPanelName | undefined {
  const panel = window.history.state?.companionPanel
  return panel === 'resources' || panel === 'context' || panel === 'settings' ? panel : undefined
}
function listRoute({ context, kind, namespace }: ReadState): CompanionRoute | undefined {
  if (!context || !kind) return
  const { group, version, resource } = kind
  return { view: 'list', context, group, version, resource, namespace }
}
const browserEvents = () => new EventSource('/companion/api/v1/events')
// A pending offline logout must outlast a tab, just like the HttpOnly cookie.
// Only the pending flag goes here. Storage access itself can throw in private mode.
const logoutStorage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
  removeItem: (key: string) => window.localStorage.removeItem(key),
}
const LogsView = lazy(() => import('./LogsView').then(module => ({ default: module.LogsView })))
const ResourceDetailView = lazy(() => import('./PodDetailView').then(module => ({ default: module.ResourceDetailView })))
type ActionNotice = { message: string; sessionGeneration: number; identity: ResourceIdentity; requestId?: string; outcome?: ActionOutcome; review?: ReviewedAction; uncertain?: boolean }

export function actionNoticeMatches(notice: ActionNotice | undefined, sessionGeneration: number, identity: ResourceIdentity | undefined) {
  return !!notice && !!identity && notice.sessionGeneration === sessionGeneration && notice.identity.context === identity.context && notice.identity.group === identity.group && notice.identity.version === identity.version && notice.identity.resource === identity.resource && notice.identity.namespace === identity.namespace && notice.identity.name === identity.name && notice.identity.uid === identity.uid
}

export function actionUncertaintyNotice(sessionGeneration: number, identity: ResourceIdentity): ActionNotice {
  return { message: 'Outcome unknown; refresh before deciding whether to try again.', sessionGeneration, identity, uncertain: true }
}

function ResourceIdentityBar({ kind, name, location, uid, byName }: {
  kind: string; name: string; location: string; uid?: string; byName: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  return <div className="phone-resource-identity" data-expanded={expanded}>
    <h1 aria-label={name}>
      <button type="button" aria-label="Resource identity" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <strong>{kind} · {name}</strong><span>{location}</span>
      </button>
    </h1>
    {expanded && uid && <small>UID {uid}</small>}
    {expanded && byName && <small>Linked by name. Verify the UID.</small>}
  </div>
}

export default function CompanionApp() {
  const scope = useMemo(() => new ScopeManager(), [])
  const history = useMemo(() => new CompanionHistory(window.history), [])
  const api = useMemo(() => new CompanionAPI(), [])
  const reads = useMemo(() => new ReadController(api), [api])
  const [panel, setPanel] = useState(panelFromHistory)
  const [detailName, setDetailName] = useState<string | undefined>()
  const [detailUID, setDetailUID] = useState<string | undefined>()
  const [logsOpen, setLogsOpen] = useState(false)
  const [scopeNonce, setScopeNonce] = useState(0)
  const navigationRequest = useRef(0)
  const [restore, setRestore] = useState<ListMemory>()
  const [problems, setProblems] = useState(false)
  const [logSelection, setLogSelection] = useState<{ container?: string; previous?: boolean; wrap?: boolean }>()
  const rememberLogs = useCallback((selection: { container?: string; previous: boolean; wrap: boolean }) => {
    const state = window.history.state
    if (state?.route?.view === 'logs') window.history.replaceState({ ...state, logSelection: selection }, '')
  }, [])
  const trail = useMemo(() => new DetailTrail(), [])
  const header = useRef<HTMLElement>(null)
  const [actionNotices, setActionNotices] = useState<ActionNotice[]>([])
  const [actionBusy, setActionBusy] = useState(false)
  const actionResult = useRef<HTMLElement>(null)
  const revealAction = useRef<{ notice: ActionNotice; navigation: number }>()
  const session = useMemo(() => new SessionController({
    api, hash: () => window.location.hash,
    replaceURL: () => window.history.replaceState({ entryKey: crypto.randomUUID() }, '', rootURL()),
    storage: logoutStorage, eventSource: browserEvents,
    onClear: () => {
      navigationRequest.current++
      scope.invalidate()
      reads.clear()
      trail.clear()
      setPanel(undefined)
      setActionNotices([])
      revealAction.current = undefined
      setActionBusy(false)
      setDetailName(undefined)
      setDetailUID(undefined)
      setLogsOpen(false)
      setLogSelection(undefined)
      setRestore(undefined)
      setProblems(false)
    },
  }), [api, reads, scope, trail])
  const validateLogSession = useCallback(() => session.validateSession('reconnect'), [session])
  const pairFromLink = useCallback((link: string) => session.pairFromLink(link, window.location.origin), [session])
  const [sessionState, setSessionState] = useState<SessionState>(session.snapshot())
  const mayBrowse = sessionState.phase === 'authenticated' && sessionState.connected && !sessionState.reviewDesktop
  const [readState, setReadState] = useState<ReadState>(reads.snapshot())
  const initializedGeneration = useRef(-1)

  useEffect(() => {
    const previousRestoration = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    const unsubSession = session.subscribe(setSessionState)
    const unsubRead = reads.subscribe(setReadState)
    const onHashChange = () => {
      if (window.location.hash.startsWith('#pair=')) void session.bootstrap()
    }
    const onStorage = (event: StorageEvent) => session.observeLogout(event)
    window.addEventListener('storage', onStorage)
    window.addEventListener('hashchange', onHashChange)
    void session.bootstrap()
    return () => {
      window.history.scrollRestoration = previousRestoration
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('hashchange', onHashChange)
      unsubSession()
      unsubRead()
      session.dispose()
      reads.dispose()
    }
  }, [reads, session])
  useEffect(() => {
    if (mayBrowse && initializedGeneration.current !== sessionState.generation) {
      initializedGeneration.current = sessionState.generation
      const route = parseRoute(window.location.search) || undefined
      setLogsOpen(route?.view === 'logs')
      setDetailName(route?.view !== 'list' ? route?.name : undefined)
      setDetailUID(route?.view !== 'list' ? route?.uid : undefined)
      void reads.initialize(sessionState.session?.initialContext || '', route)
    }
  }, [reads, mayBrowse, sessionState.generation, sessionState.session?.initialContext])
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
        if (!ok || session.snapshot().reviewDesktop || request !== navigationRequest.current) return
        if (!reads.snapshot().kind) {
          // A phone can suspend while contexts or the deep link's kind are still loading.
          const route = parseRoute(window.location.search) || undefined
          void reads.initialize(reads.snapshot().context || session.snapshot().session?.initialContext || '', route)
        } else if (detailName) void reads.loadDetail(detailName, detailUID)
        else void reads.refresh()
      })
    }
    const onPop = () => {
      // Pairing fragments are consumed by hashchange, not resource navigation.
      if (window.location.hash.startsWith('#pair=') || session.snapshot().reviewDesktop) return
      const nextPanel = panelFromHistory()
      if (panel || nextPanel) {
        // A sheet is one history entry, even when switching tabs. Dismissing
        // it keeps the underlying screen mounted and discards pending edits.
        if (!nextPanel) header.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.focus({ preventScroll: true })
        setPanel(nextPanel)
        return
      }
      const request = ++navigationRequest.current
      setRestore(undefined)
      setLogSelection(undefined)
      const route = parseRoute(window.location.search) || { view: 'list' as const, context: '', group: '', version: '', resource: '', namespace: '' }
      const memory = history.restore(window.history.state)
      if (!route || route.view === 'list') {
        scope.invalidate()
        setScopeNonce(value => value + 1)
        setLogsOpen(false)
        setDetailName(undefined); setDetailUID(undefined)
        void restoreListAfterPop(route, memory,
          async () => await session.resume() && !session.snapshot().reviewDesktop && request === navigationRequest.current,
          restored => restored.context ? reads.loadListRoute(restored, memory?.list?.search)
            : reads.initialize(session.snapshot().session?.initialContext || ''),
          list => {
            if (request !== navigationRequest.current) return
            setProblems(!!list?.problems)
            setRestore(list ?? { search: '', scroll: 0 })
          })

        return
      }
      scope.invalidate()
      setScopeNonce(value => value + 1)
      reads.beginDetailNavigation()
      if (route.view === 'logs') setLogSelection(window.history.state?.logSelection)
      setLogsOpen(route.view === 'logs')
      setDetailName(route.name); setDetailUID(route.uid)
      void session.resume().then(ok => { if (ok && !session.snapshot().reviewDesktop && request === navigationRequest.current) void reads.loadDetailRoute(route) })
    }
    window.addEventListener('pageshow', onVisible); document.addEventListener('visibilitychange', onVisible); window.addEventListener('popstate', onPop)
    return () => { window.removeEventListener('pageshow', onVisible); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('popstate', onPop) }
  }, [detailName, detailUID, history, panel, reads, scope, session])
  useEffect(() => {
    if (detailName) window.scrollTo(0, 0)
  }, [detailName, detailUID, logsOpen])
  useEffect(() => { reads.startPolling(document.visibilityState === 'visible' && mayBrowse, !detailName && !logsOpen); return () => reads.stopPolling() }, [detailName, logsOpen, reads, mayBrowse])
  useEffect(() => { reads.startDetailPolling(document.visibilityState === 'visible' && mayBrowse, Boolean(detailName && !logsOpen && !actionBusy)); return () => reads.stopDetailPolling() }, [actionBusy, detailName, logsOpen, reads, mayBrowse])

  const open = useCallback((item: ResourceSummary, memory: ListMemory) => {
    navigationRequest.current++
    const route = routeFromIdentity(item.identity)
    history.openDetail(route, { ...listFallback(route), namespace: reads.snapshot().namespace }, memory)
    setRestore(undefined)
    setLogsOpen(false)
    setDetailName(item.identity.name)
    setDetailUID(item.identity.uid)
    setPanel(undefined)
    scope.invalidate()
    setScopeNonce(value => value + 1)
    void reads.loadDetailRoute(route)
  }, [history, reads, scope])
  const onRestored = useCallback(() => setRestore(undefined), [])
  const onSearch = useCallback((search: string) => { setRestore(undefined); reads.setSearch(search) }, [reads])
  const onProblems = useCallback((value: boolean) => { setRestore(undefined); setProblems(value) }, [])
  const onRefreshList = useCallback(() => { void reads.refresh() }, [reads])
  const showUpdates = useCallback(() => reads.showUpdates(), [reads])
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
  // A named reference (for example spec.nodeName) has no UID until the first
  // read. Bind future refreshes and history visits to the object just seen.
  useEffect(() => {
    if (!detail || detailUID || !detail.identity.uid || detail.identity.name !== detailName) return
    setDetailUID(detail.identity.uid)
    const route = routeFromIdentity(detail.identity, logsOpen ? 'logs' : 'detail')
    const state = window.history.state
    window.history.replaceState(state?.route ? { ...state, route } : state, '', routeURL(route))
  }, [detail, detailUID, detailName, logsOpen])
  const viewScope = useMemo<ViewScope | undefined>(() => detail ? scope.replace(sessionState.generation, detail.identity) : undefined, [detail, scope, scopeNonce, sessionState.generation])
  const allowed = sessionState.phase === 'authenticated' && sessionState.connected
  const relatedNotices = actionNotices.filter(notice => actionNoticeMatches(notice, sessionState.generation, detail?.identity)).reverse()
  const matchingActionNotice = relatedNotices[0]
  const rememberAction = (notice: ActionNotice) => {
    if (notice.requestId && viewScope?.isCurrent()) revealAction.current = { notice, navigation: navigationRequest.current }
    setActionNotices(current => {
      const retained = current.filter(value => !actionNoticeMatches(value, notice.sessionGeneration, notice.identity) ||
        (notice.requestId && value.requestId && notice.requestId !== value.requestId))
      // Unresolved requests remain locked across list, kind and context changes
      // until explicitly checked or this session ends.
      const pending = (value: ActionNotice) => value.uncertain ||
        (value.requestId && value.outcome?.outcome !== 'failed' && value.outcome?.outcome !== 'accepted')
      return [...retained.filter(pending), ...retained.filter(value => !pending(value)).slice(-19), notice]
    })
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

  const changeSelection = (load: () => Promise<void>) => {
    scope.invalidate(); setScopeNonce(value => value + 1)
    navigationRequest.current++
    setLogsOpen(false); setDetailName(undefined); setDetailUID(undefined)
    setPanel(undefined); setRestore(undefined); setLogSelection(undefined); setProblems(false)
    window.scrollTo(0, 0)
    void load()
    const route = listRoute(reads.snapshot())
    window.history.replaceState(route ? { route } : {}, '', route ? routeURL(route) : rootURL())
  }

  const closePanel = () => {
    if (panel && panelFromHistory()) window.history.back()
    else setPanel(undefined)
  }
  const selectPanel = (next: NavigationPanelName) => {
    if (panel === next) return closePanel()
    if (panel) {
      window.history.replaceState({ ...window.history.state, companionPanel: next }, '')
    } else {
      const route = !detailName && listRoute(readState)
      if (route) {
        const list = { search: readState.search, problems, scroll: window.scrollY }
        window.history.replaceState({ route, list } satisfies HistoryMemory, '', routeURL(route))
      }
      window.history.pushState({ ...window.history.state, companionPanel: next }, '')
    }
    setPanel(next)
  }
  const refreshDetail = () => {
    scope.invalidate()
    setScopeNonce(value => value + 1)
    if (detailName) void reads.loadDetail(detailName, detailUID)
  }
  const checkDetail = async () => {
    if (!detail || actionBusy) return
    const { name, uid } = detail.identity
    await reads.loadDetail(name, uid, 'refresh')
    const updated = reads.snapshot().detail
    if (matchingActionNotice?.uncertain && updated && updated !== detail &&
        actionNoticeMatches(matchingActionNotice, sessionState.generation, updated.identity)) {
      const observation = updated.metadata.deletionTimestamp ? 'The pod is terminating.' : 'This pod was still present when checked.'
      setActionNotices(current => current.map(notice => notice !== matchingActionNotice ? notice : {
        ...notice, uncertain: false, message: observation + ' The earlier eviction outcome is still unknown.',
      }))
    }
  }
  if (!allowed) return <Gate state={sessionState} onPair={pairFromLink} onRetry={() => void (sessionState.phase === 'logoutPending' ? session.retryLogout() : session.bootstrap())} />
  if (sessionState.reviewDesktop && sessionState.session) return <ConfirmDesktop session={sessionState.session}
    confirm={() => session.confirmDesktop(sessionState.generation)} logout={() => void session.logout()} />
  const pairingNotice = <PairingNotice expiresAt={sessionState.session?.cookieExpiresAt} onRenew={() => session.validateSession('renew')} />
  if (logsOpen && detail && viewScope) {
    return <Suspense fallback={<p className="companion-content" role="status">Opening logs…</p>}>
      <LogsView detail={detail} scope={viewScope} api={api} initialContainer={logSelection?.container} initialPrevious={logSelection?.previous}
        initialWrap={logSelection?.wrap} onSelection={rememberLogs} pairingNotice={pairingNotice} validateSession={validateLogSession} onBack={() => {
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
    }} /></Suspense>
  }

  const location = [
    readState.context || 'Choose a context',
    readState.kind?.namespaced ? readState.namespace || 'All namespaces' : readState.kind ? 'Cluster-wide' : '',
  ].filter(Boolean).join(' · ')
  const podKind = readState.kinds.find(kind => kind.group === '' && kind.resource === 'pods' && kind.version === 'v1')
  const selectedPod = !!podKind && readState.kind?.group === '' && readState.kind.resource === 'pods'
  const follow = (route: CompanionRoute, field: string) => {
    if (!detail || !viewScope?.isCurrent() || actionBusy) return
    trail.remember(detail.identity.uid, field)
    navigationRequest.current++
    scope.invalidate()
    const originKind = detail.kind.kind || 'resource'
    window.history.pushState({ route, originKind, byName: !route.uid }, '', routeURL(route))
    setDetailName(route.name)
    setDetailUID(route.uid)
    setScopeNonce(value => value + 1)
    void reads.loadDetailRoute(route)
  }
  const originKind = window.history.state?.originKind
  const backLabel = typeof originKind === 'string' ? 'Back to ' + (originKind === 'Pod' ? 'pod' : originKind) + ' details' : 'Back to resource list'
  const summary = !detail && detailUID && readState.phase === 'loading'
    ? readState.items.find(item => item.identity.uid === detailUID && item.identity.name === detailName) : undefined
  return <main className="companion-app">
    <header className="companion-header" ref={header} onKeyDown={event => {
      if (panel && event.key === 'Escape') { event.preventDefault(); closePanel() }
    }}>
      {panel !== 'settings' && pairingNotice}
      {detailName ? <div className="companion-detail-bar">
        <button type="button" className="companion-back" aria-label={backLabel} onClick={back}><Icon name="back" /> Back</button>
        <ResourceIdentityBar key={detailName} kind={readState.kind?.kind || 'Resource'} name={detailName}
          location={location} uid={detailUID} byName={!!window.history.state?.byName} />
        <button type="button" aria-label="Refresh details" onClick={checkDetail} disabled={!detail || actionBusy}><Icon name="refresh" /></button>
      </div> : <div className="companion-location">
        <Icon name="pods" size={23} /><strong>Kubikles</strong><small title={location}>{location}</small>
      </div>}
      <NavigationButtons active={panel} selectedPod={selectedPod} hasPods={!!podKind} onPods={() => {
        if (!podKind) return
        if (selectedPod && !detailName) { closePanel(); window.scrollTo(0, 0) }
        else changeSelection(() => reads.selectKind(podKind))
      }} onSelect={selectPanel} />
      {panel ? <>
        <button type="button" tabIndex={-1} className="companion-scrim" aria-label="Dismiss navigation" onClick={closePanel} />
        <NavigationPanel key={panel} panel={panel} state={readState} onClose={closePanel}
          api={api} reads={reads}
          onScope={(context, namespace) => changeSelection(() => reads.selectScope(context, namespace))}
          onKind={kind => readState.kind && kindKey(kind) === kindKey(readState.kind) && !detailName ? closePanel() : changeSelection(() => reads.selectKind(kind))}
          session={sessionState.session} pairingNotice={pairingNotice} onLogout={() => void session.logout()} />
      </> : null}
    </header>
    <div ref={node => { if (node) node.inert = !!panel }}>
      {detailName ? <section className="companion-content companion-detail-page">
        {summary ? <p className="companion-cached">{summary.status} {summary.ready ? summary.ready.ready + '/' + summary.ready.total + ' ready' : ''} · Checking details…</p> : null}
        {matchingActionNotice && !matchingActionNotice.requestId ? <div className="companion-warning" role="status">
          <p>{matchingActionNotice.message}</p>
          {matchingActionNotice.uncertain ? <button type="button" onClick={checkDetail}>Check pod status</button> : null}
        </div> : null}
        {readState.error ? <div className="companion-error" role="alert">
          <p>{readState.error.code === 'stale_resource' ? 'This resource was replaced. It was not opened.' : readState.error.message}</p>
          {readState.error.retryable ? <button type="button" onClick={refreshDetail}>Retry details</button> : null}
        </div> : null}
        {detail && viewScope ? <Suspense fallback={<p role="status">Loading resource…</p>}>
          <ResourceDetailView detail={detail} scope={viewScope} api={api} events={readState.events}
          locked={matchingActionNotice?.uncertain} kinds={readState.kinds} follow={follow} position={trail.restore(detail.identity.uid)}
          actionResult={matchingActionNotice?.requestId ? {
            resultRef: actionResult, requestId: matchingActionNotice.requestId, message: matchingActionNotice.message,
            outcome: matchingActionNotice.outcome, identity: matchingActionNotice.identity, review: matchingActionNotice.review,
            earlier: relatedNotices.slice(1).flatMap(item => item.outcome ? [{ outcome: item.outcome, review: item.review }] : []),
          } : undefined}
          onOpenLogs={(container, previous, field = 'logs') => {
            trail.remember(detail.identity.uid, field)
            navigationRequest.current++
            const route = routeFromIdentity(detail.identity, 'logs')
            window.history.pushState({ route, logSelection: { container, previous } }, '', routeURL(route))
            setLogSelection({ container, previous })
            setLogsOpen(true)
            setScopeNonce(value => value + 1)
          }}
          onRefresh={refreshDetail}
          onActionTerminal={message => rememberAction({ message, sessionGeneration: sessionState.generation, identity: detail.identity })}
          onActionUncertain={() => rememberAction(actionUncertaintyNotice(sessionState.generation, detail.identity))}
          onActionOutcome={(outcome, review) => rememberAction({
            message: outcome.message, sessionGeneration: sessionState.generation, identity: outcome.identity, requestId: outcome.requestId, outcome, review,
          })}
          onActionUnknown={(requestId, identity, review) => rememberAction({
            message: 'Outcome unknown; check the recorded outcome before deciding whether to try again.',
            sessionGeneration: sessionState.generation, identity, requestId, review,
          })}
          onActionBusyChange={setActionBusy} /></Suspense> : !summary && readState.phase === 'loading' ? <p role="status">Loading resource…</p> : null}
      </section> : <ResourceListView key={JSON.stringify([readState.context, readState.kind?.group, readState.kind?.resource, readState.namespace])}
        state={readState} onSearch={onSearch} onRefresh={onRefreshList} onOpen={open} onUpdates={showUpdates}
        restore={restore} onRestored={onRestored} problems={problems} onProblems={onProblems} />}
    </div>
  </main>
}

export function Gate({ state, onRetry, onPair }: { state: SessionState; onRetry: () => void; onPair: (link: string) => boolean }) {
  const ready = state.gate === 'ready'
  const needsInvitation = state.gate === 'ended' || state.gate === 'invitation' || state.gate === 'signedOut'
  const canRetry = (state.phase === 'reconnecting' && !!state.message) || state.phase === 'logoutPending' || state.gate === 'unreachable'
  const isError = state.phase === 'unauthenticated' && !ready && state.gate !== 'signedOut'
  const title = ready ? 'Pair this phone' : state.phase === 'logoutPending' ? 'Logout incomplete'
    : state.gate === 'signedOut' ? 'Signed out' : state.gate === 'ended' ? 'Session ended'
    : canRetry ? 'Disconnected' : state.gate === 'invitation' ? 'New invitation needed' : undefined
  return <main className="companion-gate">
    <div className="companion-brand"><Icon name="pods" size={28} /><h1>Kubikles Companion</h1></div>
    {title ? <h2>{title}</h2> : null}
    {typeof window !== 'undefined' && (ready || needsInvitation) && <p className="phone-endpoint">{window.location.origin}</p>}
    <p className="companion-gate-status" role={isError ? 'alert' : 'status'}>
      {state.message || (state.phase === 'pairing' ? 'Pairing this phone…' : 'Checking your companion session…')}
    </p>
    {ready ? <>
      <ol className="companion-pair-steps">
        <li><strong>Check the connection</strong>
          <p>If your browser showed no warning, choose <b>It opened without a warning</b> on your computer.</p>
          <p className="companion-warning">Saw a warning? Stop and check the certificate in Link phone. Compare the full SHA-256 fingerprint before continuing.</p>
        </li>
        <li><strong>Create invitation</strong><p>Select this option in Kubikles on your computer.</p></li>
        <li><strong>Scan the new QR code</strong><p>Use this phone to finish pairing.</p></li>
      </ol>
    </> : null}
    {needsInvitation ? <p className="companion-pair-help">On your computer, open <strong>Link phone → Pair phone</strong>. Scan a new invitation with this phone.</p> : null}
    {ready || needsInvitation ? <PairPhone onPair={onPair} /> : null}
    {canRetry ? <button type="button" className="companion-primary" onClick={onRetry}>{state.phase === 'logoutPending' ? 'Retry logout' : 'Retry'}</button> : null}
  </main>
}

export async function restoreListAfterPop(
  route: CompanionRoute,
  memory: HistoryMemory | undefined,
  resume: () => Promise<boolean>,
  loadListRoute: (route: CompanionRoute) => Promise<void>,
  restore: (list: ListMemory | undefined) => void,
) {
  if (!await resume()) return
  const loading = loadListRoute(route)
  // Apply the saved filters before page one. The list restores its anchor
  // as soon as that UID arrives, unless the user starts another search.
  restore(memory?.list)
  await loading
}

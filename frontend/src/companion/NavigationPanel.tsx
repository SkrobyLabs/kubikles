import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { groupResourceKinds, kindKey } from './resourceGroups'
import { ScopePicker } from './ScopePicker'
import type { CompanionAPI } from './api'
import type { ReadController, ReadState } from './readController'
import { SessionSettings } from './SessionIdentity'
import type { ResourceKind, SessionInfo } from './types'
import { Icon } from './Icon'
import { WindowedList } from './WindowedList'

export type NavigationPanelName = 'context' | 'resources' | 'settings'
const titles = { context: 'Context', resources: 'Resources', settings: 'Settings' }

type ButtonsProps = {
  active?: NavigationPanelName
  selectedPod: boolean
  hasPods: boolean
  onPods: () => void
  onSelect: (panel: NavigationPanelName) => void
}

export function NavigationButtons({ active, selectedPod, hasPods, onPods, onSelect }: ButtonsProps) {
  return <div className="companion-nav-tabs" role="group" aria-label="Companion navigation">
    <button type="button" disabled={!hasPods} aria-current={selectedPod && !active ? 'page' : undefined} onClick={onPods}>
      <Icon name="pods" /><span>Pods</span>
    </button>
    {(['context', 'resources', 'settings'] as const).map(panel => <button key={panel} type="button" aria-expanded={active === panel}
      aria-current={!selectedPod && !active && panel === 'resources' ? 'page' : undefined}
      aria-controls="companion-navigation" onClick={() => onSelect(panel)}>
      <Icon name={panel} /><span>{titles[panel]}</span>
    </button>)}
  </div>
}

type PanelProps = {
  panel: NavigationPanelName
  state: ReadState
  onClose: () => void
  api: CompanionAPI
  reads: ReadController
  onScope: (context: string, namespace: string) => void
  onKind: (kind: ResourceKind) => void
  pairingNotice?: ReactNode
  session?: Omit<SessionInfo, 'csrfToken'>
  onLogout: () => void
}

export function NavigationPanel({ panel, state, onClose, api, reads, onScope, onKind, onLogout, session, pairingNotice }: PanelProps) {
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => { close.current?.focus({ preventScroll: true }) }, [panel])
  return <nav id="companion-navigation" className="companion-menu" data-panel={panel} data-list-viewport aria-label={titles[panel] + ' navigation'}>
    <div className="companion-panel-heading">
      <h2>{titles[panel]}</h2>
      <button ref={close} type="button" aria-label="Close navigation" onClick={onClose}><Icon name="close" /></button>
    </div>
    {panel === 'context' && <ScopePicker key={state.context} state={state} reads={reads} api={api} onScope={onScope} />}
    {panel === 'resources' ? <>
      {state.kind?.namespaced ? <ScopePicker key={state.context} compact state={state} reads={reads} api={api} onScope={onScope} /> :
        state.kind && <p>{state.kind.label} are cluster scoped.</p>}
      {state.discovering ? <p role="status">Loading resource kinds…</p> : null}
      {state.discoveryFailed ? <p role="status">Some resource kinds or namespaces are unavailable. Refresh the list to retry.</p> : null}
      {!state.discoveryFailed && state.warnings.map(warning => <p key={warning} role="status">{warning}</p>)}
      {!state.kinds.length
        ? !state.discovering && <p>Select a context, or refresh to retry discovery.</p>
        : <ResourceKindGroups reads={reads} kinds={state.kinds} selected={state.kind} onSelect={onKind} />}
    </> : null}
    {panel === 'settings' && pairingNotice}
    {panel === 'settings' && <SessionSettings session={session} context={state.context} logout={onLogout} />}
  </nav>
}

function KindCount({ count }: { count?: number }) {
  return <span className="phone-kind-count" data-unknown={count == null} aria-label={count == null ? 'Count unknown' : count + ' resources'}>
    {count ?? '–'}
  </span>
}

function Branch({ title, count, selected, children }: { title: string; count: number; selected: boolean; children: () => ReactNode }) {
  const [open, setOpen] = useState(selected)
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{title}<span>{count}</span></summary>
    {open ? <div className="companion-group-items">{children()}</div> : null}
  </details>
}

function ResourceKindGroups({ kinds, selected, onSelect, reads }: { reads: ReadController; kinds: ResourceKind[]; selected?: ResourceKind; onSelect: (kind: ResourceKind) => void }) {
  const [search, setSearch] = useState('')
  const term = search.trim().toLocaleLowerCase()
  const active = (kind: ResourceKind) => !!selected && kindKey(selected) === kindKey(kind)
  const index = useMemo(() => kinds.map(kind => ({
    kind, text: [kind.label, kind.kind, kindKey(kind), kind.group || 'core/' + kind.version + '/' + kind.resource].join(' ').toLocaleLowerCase(),
  })), [kinds])
  const sections = useMemo(() => groupResourceKinds(kinds), [kinds])
  const matches = useMemo(() => term ? index.filter(entry => entry.text.includes(term)).map(entry => entry.kind) : [], [index, term])
  const rows = (values: ResourceKind[]) => <WindowedList className="companion-kinds" items={values} estimate={52}
    rowKey={kindKey} render={kind => <button type="button" aria-label={term ? undefined : kind.label}
      aria-pressed={active(kind)} onClick={() => onSelect(kind)}>
      <span>{kind.label}<small>{kind.group || 'core'}/{kind.version}</small></span>
      <KindCount count={reads.loadedCount(kind)} />
    </button>} />
  return <div className="companion-resource-groups">
    <div className="companion-kind-head">
    <div className="companion-kind-search">
      <input type="search" placeholder="Find kind or API group" aria-label="Find resource kind" autoCapitalize="off" autoComplete="off"
        spellCheck={false} value={search} onChange={event => setSearch(event.target.value)} />
      {term ? <button type="button" aria-label="Clear search" onClick={() => setSearch('')}><Icon name="close" /></button> : null}
    </div>
    {selected ? <p className="companion-current">Current · <strong>{selected.label}</strong> · {selected.group || 'core'}/{selected.version}</p> : null}
    </div>
    <small className="phone-count-key"><KindCount /> No complete list for this scope</small>
    {term ? (matches.length ? rows(matches) : <p role="status">No resource kinds match this search.</p>)
      : sections.map(section => <Branch key={section.id} title={section.title}
        selected={section.items.some(active) || section.apiGroups.some(group => group.items.some(active))}
        count={section.items.length + section.apiGroups.reduce((total, group) => total + group.items.length, 0)}>
        {() => <>
          {section.items.length ? rows(section.items) : null}
          {section.apiGroups.map(group => <Branch key={group.group} title={group.group || 'Other resources'}
            selected={group.items.some(active)} count={group.items.length}>{() => rows(group.items)}</Branch>)}
        </>}
      </Branch>)}
  </div>
}

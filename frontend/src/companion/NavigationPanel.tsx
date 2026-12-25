import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { groupResourceKinds, kindKey } from './resourceGroups'
import type { ReadState } from './readController'
import type { ResourceKind } from './types'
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
  onContext: (value: string) => void
  onNamespace: (value: string) => void
  onKind: (kind: ResourceKind) => void
  onLogout: () => void
}

export function NavigationPanel({ panel, state, onClose, onContext, onNamespace, onKind, onLogout }: PanelProps) {
  const close = useRef<HTMLButtonElement>(null)
  const [pending, setPending] = useState(state.context)
  useEffect(() => { close.current?.focus({ preventScroll: true }) }, [panel])
  return <nav id="companion-navigation" className="companion-menu" data-panel={panel} data-list-viewport aria-label={titles[panel] + ' navigation'}>
    <div className="companion-panel-heading">
      <h2>{titles[panel]}</h2>
      <button ref={close} type="button" aria-label="Close navigation" onClick={onClose}><Icon name="close" /></button>
    </div>
    {panel === 'context' ? <div className="companion-selectors">
      <small>Current context</small><strong>{state.context || 'No context selected'}</strong>
      <label>Kubernetes context
        <select aria-label="Kubernetes context" value={pending} onChange={event => setPending(event.target.value)}>
          <option value="" disabled>Select context</option>
          {state.contexts.map(context => <option key={context}>{context}</option>)}
        </select>
      </label>
      <p>Only this phone switches context. The desktop stays on its current context.</p>
      <button className="companion-primary" type="button" disabled={!pending || pending === state.context} onClick={() => onContext(pending)}>
        {pending && pending !== state.context ? 'Use ' + pending : 'Use context'}
      </button>
    </div> : null}
    {panel === 'resources' ? <>
      <div className="companion-selectors">
        {state.kind?.namespaced ? <>
          <label>Namespace
            <select aria-label="Namespace" value={state.namespace} onChange={event => onNamespace(event.target.value)}>
              <option value="">All namespaces</option>
              {state.namespace && !state.namespaces.includes(state.namespace) ? <option>{state.namespace}</option> : null}
              {state.namespaces.map(namespace => <option key={namespace}>{namespace}</option>)}
            </select>
          </label>
          <details open={!state.namespaces.length && !state.discovering}>
            <summary>Enter a namespace manually</summary>
            <form onSubmit={event => {
              event.preventDefault()
              const data = new FormData(event.currentTarget)
              onNamespace(String(data.get('namespace') || '').trim())
            }}>
              <input name="namespace" aria-label="Enter namespace" defaultValue={state.namespace} placeholder="Namespace name"
                autoCapitalize="off" autoComplete="off" spellCheck={false} />
              <button type="submit">Apply namespace</button>
            </form>
          </details>
        </> : state.kind ? <p>{state.kind.label} are cluster scoped.</p> : null}
      </div>
      {state.discovering ? <p role="status">Loading resource kinds…</p> : null}
      {state.discoveryFailed ? <p role="status">Some resource kinds or namespaces are unavailable. Refresh the list to retry.</p> : null}
      {!state.kinds.length
        ? !state.discovering && <p>Select a context, or refresh to retry discovery.</p>
        : <ResourceKindGroups kinds={state.kinds} selected={state.kind} onSelect={onKind} />}
    </> : null}
    {panel === 'settings' ? <>
      <div className="companion-connection">{window.location.protocol === 'https:' ? <Icon name="lock" /> : null}
        <div><strong>{window.location.protocol === 'https:' ? 'Connected over HTTPS' : 'Connected'}</strong>
        <small>Kubikles desktop · {window.location.host}</small></div></div>
      <details>
        <summary>Connection diagnostics</summary>
        <p>Open Debug Logs on the desktop, refresh here, and look for Companion entries in the Kubernetes (k8s) category.</p>
      </details>
      <p>Logging out disconnects this phone. Scan a new invitation to reconnect.</p>
      <button type="button" className="companion-danger" onClick={onLogout}>Log out</button>
    </> : null}
  </nav>
}

function Branch({ title, count, selected, children }: { title: string; count: number; selected: boolean; children: () => ReactNode }) {
  const [open, setOpen] = useState(selected)
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{title}<span>{count}</span></summary>
    {open ? <div className="companion-group-items">{children()}</div> : null}
  </details>
}

function ResourceKindGroups({ kinds, selected, onSelect }: { kinds: ResourceKind[]; selected?: ResourceKind; onSelect: (kind: ResourceKind) => void }) {
  const [search, setSearch] = useState('')
  const term = search.trim().toLocaleLowerCase()
  const active = (kind: ResourceKind) => !!selected && kindKey(selected) === kindKey(kind)
  const index = useMemo(() => kinds.map(kind => ({
    kind, text: [kind.label, kind.kind, kindKey(kind)].join(' ').toLocaleLowerCase(),
  })), [kinds])
  const sections = useMemo(() => groupResourceKinds(kinds), [kinds])
  const matches = useMemo(() => term ? index.filter(entry => entry.text.includes(term)).map(entry => entry.kind) : [], [index, term])
  const rows = (values: ResourceKind[]) => <WindowedList className="companion-kinds" items={values} estimate={52}
    rowKey={kindKey} render={kind => <button type="button" aria-label={term ? undefined : kind.label}
      aria-pressed={active(kind)} onClick={() => onSelect(kind)}>
      <span>{kind.label}<small>{kind.group || 'core'}/{kind.version}</small></span>
      {active(kind) ? <Icon name="check" /> : null}
    </button>} />
  return <div className="companion-resource-groups">
    <div className="companion-kind-search">
      <input type="search" placeholder="Find kind or API group" aria-label="Find resource kind" autoCapitalize="off" autoComplete="off"
        spellCheck={false} value={search} onChange={event => setSearch(event.target.value)} />
      {term ? <button type="button" aria-label="Clear search" onClick={() => setSearch('')}><Icon name="close" /></button> : null}
    </div>
    {selected ? <p className="companion-current">Current · <strong>{selected.label}</strong> · {selected.group || 'core'}/{selected.version}</p> : null}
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

import { groupResourceKinds, kindKey } from './resourceGroups'
import type { ReadState } from './readController'
import type { ResourceKind } from './types'

export type NavigationPanelName = 'context' | 'resources' | 'settings'
const titles = { context: 'Context', resources: 'Resources', settings: 'Settings' }

export function NavigationButtons({ active, onSelect }: { active?: NavigationPanelName; onSelect: (panel: NavigationPanelName) => void }) {
  return <div className="companion-nav-tabs">{(['context', 'resources', 'settings'] as const).map(panel => <button key={panel} type="button" aria-expanded={active === panel} aria-controls="companion-navigation" onClick={() => onSelect(panel)}>
    <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {panel === 'context' ? <><circle cx="12" cy="5" r="3" /><circle cx="5" cy="19" r="3" /><circle cx="19" cy="19" r="3" /><path d="M12 8v4M5 16v-4h14v4" /></> : panel === 'resources' ? <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></> : <><path d="M4 6h16M4 12h16M4 18h16" /><circle cx="9" cy="6" r="2" fill="currentColor" /><circle cx="15" cy="12" r="2" fill="currentColor" /><circle cx="8" cy="18" r="2" fill="currentColor" /></>}
    </svg><span>{titles[panel]}</span>
  </button>)}</div>
}

export function NavigationPanel({ panel, state, onClose, onContext, onNamespace, onKind, onLogout }: {
  panel: NavigationPanelName; state: ReadState; onClose: () => void; onContext: (value: string) => void; onNamespace: (value: string) => void; onKind: (kind: ResourceKind) => void; onLogout: () => void
}) {
  return <nav id="companion-navigation" className="companion-menu" aria-label={`${titles[panel]} navigation`}>
    <div className="companion-panel-heading"><h2>{titles[panel]}</h2><button type="button" aria-label="Close navigation" onClick={onClose}>Close</button></div>
    {panel === 'context' ? <div className="companion-selectors"><label>Kubernetes context<select aria-label="Kubernetes context" value={state.context} onChange={event => onContext(event.target.value)}><option value="">Select context</option>{state.contexts.map(context => <option key={context}>{context}</option>)}</select></label><p>Changes apply to this phone only. The desktop context stays unchanged.</p></div> : null}
    {panel === 'resources' ? <>
      <div className="companion-selectors"><label>Namespace<select aria-label="Namespace" disabled={!state.kind?.namespaced} value={state.namespace} onChange={event => onNamespace(event.target.value)}><option value="">All namespaces</option>{state.namespaces.map(namespace => <option key={namespace}>{namespace}</option>)}</select></label>
      {state.kind?.namespaced ? <form onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); onNamespace(String(data.get('namespace') || '').trim()) }}><label>Or enter a namespace<input name="namespace" aria-label="Enter namespace" key={`${state.context}/${state.namespace}`} defaultValue={state.namespace} placeholder="Namespace name" /></label><button type="submit">Apply namespace</button></form> : null}</div>
      <h3>Resource kinds</h3>{!state.kinds.length ? <p>{state.phase === 'loading' ? 'Loading resource kinds…' : 'Select a context, or refresh to retry discovery.'}</p> : <ResourceKindGroups kinds={state.kinds} selected={state.kind} onSelect={onKind} />}
    </> : null}
    {panel === 'settings' ? <><p>Connected to this Kubikles desktop over HTTPS.</p><p>For connection diagnostics, open Debug Logs on the desktop, refresh here, and look for Companion entries in the Kubernetes (k8s) category.</p><button type="button" onClick={onLogout}>Log out</button></> : null}
  </nav>
}

function ResourceKindGroups({ kinds, selected, onSelect }: { kinds: ResourceKind[]; selected?: ResourceKind; onSelect: (kind: ResourceKind) => void }) {
  const active = (kind: ResourceKind) => !!selected && kindKey(selected) === kindKey(kind)
  const buttons = (items: ResourceKind[]) => items.map(kind => <button type="button" key={kindKey(kind)} aria-pressed={active(kind)} onClick={() => onSelect(kind)}>{kind.label}</button>)
  return <div className="companion-resource-groups">{groupResourceKinds(kinds).map(section => <details key={section.id} open={section.items.some(active) || section.apiGroups.some(group => group.items.some(active))}>
    <summary>{section.title}<span>{section.items.length + section.apiGroups.reduce((total, group) => total + group.items.length, 0)}</span></summary>
    <div className="companion-group-items">{buttons(section.items)}{section.apiGroups.map(group => <details key={group.group} open={group.items.some(active)}>
      <summary>{group.group || 'Other resources'}<span>{group.items.length}</span></summary><div className="companion-group-items">{buttons(group.items)}</div>
    </details>)}</div>
  </details>)}</div>
}

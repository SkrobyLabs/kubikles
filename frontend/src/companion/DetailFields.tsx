import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { CompanionRoute } from './navigation'
import type { ResourceIdentity, ResourceKind } from './types'
import { fieldReferences, resolveReference, restoreField, type DetailPosition, type Reference } from './detailTrail'

export type DetailNavigation = {
  kinds?: ResourceKind[]
  position?: DetailPosition
  follow?: (route: CompanionRoute, field: string) => void
}
type Nav = DetailNavigation & { identity: ResourceIdentity }
const Navigation = createContext<Nav | null>(null)

export function DetailFields({ children, ...value }: Nav & { children: ReactNode }) {
  const [restored] = useState(value.position)
  useEffect(() => {
    if (!restored) return
    const frame = requestAnimationFrame(() => restoreField(restored))
    return () => cancelAnimationFrame(frame)
  }, [restored])
  return <Navigation.Provider value={value}>{children}</Navigation.Provider>
}

export function useDisclosure(id: string, initial = false) {
  const nav = useContext(Navigation)
  const [open, setOpen] = useState(() => nav?.position?.disclosures.get(id) ?? initial)
  return { 'data-disclosure': id, open, onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) => setOpen(event.currentTarget.open) }
}

export function ReferenceLink({ target, field, children, optional }: {
  target: Reference; field: string; children: ReactNode; optional?: boolean
}) {
  const nav = useContext(Navigation)
  const route = nav && resolveReference(nav.identity, nav.kinds ?? [], target)
  if (!nav?.follow || !route) return optional ? null : <>{children}</>
  return <button type="button" className="companion-owner" data-field={field} onClick={() => nav.follow?.(route, field)}>
    {children}{!route.uid && <small>By name</small>}
  </button>
}

export function Json({ title, value, id = title }: { title: string; value: unknown; id?: string }) {
  if (value === undefined || value === null || (typeof value === 'object' && !Object.keys(value as object).length)) return null
  return <JsonDisclosure title={title} value={value} id={id} />
}

function JsonDisclosure({ title, value, id }: { title: string; value: unknown; id: string }) {
  const nav = useContext(Navigation)
  const disclosure = useDisclosure(id)
  const text = useMemo(() => disclosure.open ? JSON.stringify(value, null, 2) : undefined, [disclosure.open, value])
  const links = useMemo(() => disclosure.open && nav?.identity ? fieldReferences(nav.identity, title, value) : [],
    [disclosure.open, nav?.identity, title, value])
  return <details {...disclosure}>
    <summary>{title}</summary>
    {links.map(({ ref, field }) => <ReferenceLink key={field} target={ref} field={field} optional>
      <span>{field}</span>{ref.kind}/{ref.namespace ? ref.namespace + '/' : ''}{ref.name}
    </ReferenceLink>)}
    {disclosure.open && <pre>{text}</pre>}
  </details>
}

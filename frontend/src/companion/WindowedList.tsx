import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { clampRestoredScroll, type ListMemory } from './navigation'

const useLayout = typeof document === 'undefined' ? useEffect : useLayoutEffect
const threshold = 80

// Prefix sums include a final entry for the total height. Both ends of the
// rendered interval are found without walking all the rows on every scroll.
function indexAt(offsets: number[], y: number) {
  let lo = 0, hi = offsets.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (offsets[mid + 1] <= y) lo = mid + 1
    else hi = mid
  }
  return lo
}

type Props<T> = {
  items: T[]
  rowKey: (item: T) => string
  render: (item: T) => ReactNode
  className: string
  estimate: number
  restore?: ListMemory
  onRestored?: () => void
}

/** Native scrolling for short lists. Long lists measure just the mounted rows
 * so names can wrap at any font size. Search always uses the complete data. */
export function WindowedList<T>({ items, rowKey, render, className, estimate, restore, onRestored }: Props<T>) {
  const list = useRef<HTMLUListElement>(null)
  const heights = useRef(new Map<string, number>())
  const bottomScroll = useRef<number>()
  const [revision, measure] = useState(0)
  const [viewport, setViewport] = useState(() => ({ top: 0, height: typeof window === 'undefined' ? 800 : window.innerHeight }))
  const [focused, setFocused] = useState<string>()
  const windowed = items.length > threshold
  const keys = useMemo(() => items.map(rowKey), [items, rowKey])
  const offsets = useMemo(() => {
    const positions = [0]
    for (const key of keys) positions.push(positions[positions.length - 1] + (heights.current.get(key) ?? estimate))
    return positions
  }, [keys, estimate, revision])

  useLayout(() => {
    const node = list.current!
    if (!windowed) return
    const panel = node.closest<HTMLElement>('[data-list-viewport]')
    const scroller = panel || window
    const container = panel || document.documentElement
    const update = () => {
      const top = (panel?.getBoundingClientRect().top ?? 0) - node.getBoundingClientRect().top
      const height = panel?.clientHeight || window.innerHeight
      const scroll = panel?.scrollTop ?? window.scrollY
      bottomScroll.current = scroll > 0 && scroll + height >= container.scrollHeight - 1 ? scroll : undefined
      // Half a screen of overscan on each side leaves room for fast flicks.
      setViewport(old => Math.abs(top - old.top) < 96 && height === old.height ? old : { top, height })
    }
    const resize = () => { heights.current.clear(); measure(n => n + 1); update() }
    update()
    scroller.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', resize)
    return () => {
      scroller.removeEventListener('scroll', update)
      window.removeEventListener('resize', resize)
    }
  }, [windowed])

  // Mount the saved row in the first window. Its actual position depends on
  // wrapped names above it, so an estimated scroll offset alone isn't enough.
  const anchor = restore?.scroll ? restore.anchor : undefined
  const anchorIndex = anchor ? keys.indexOf(anchor.uid) : -1
  const anchorTop = anchor ? Math.min(anchor.top, Math.max(0, viewport.height - 120)) : 0
  const visibleTop = anchorIndex >= 0 ? offsets[anchorIndex] - anchorTop : viewport.top
  const extra = Math.max(360, viewport.height * .65)
  const first = windowed ? Math.min(items.length - 1, indexAt(offsets, visibleTop - extra)) : 0
  const end = windowed ? Math.min(items.length, indexAt(offsets, visibleTop + viewport.height + extra) + 1) : items.length
  const indices = Array.from({ length: end - first }, (_, i) => first + i)
  // Keep a single focused button mounted even if the user scrolls away with
  // a touch or trackpad. No focus transfer is required during normal scroll.
  const pinned = focused ? keys.indexOf(focused) : -1
  if (pinned >= 0 && pinned < first) indices.unshift(pinned)
  if (pinned >= end) indices.push(pinned)

  useLayout(() => {
    const node = list.current!
    if (!windowed || typeof ResizeObserver === 'undefined') return
    const panel = node.closest<HTMLElement>('[data-list-viewport]')
    const observer = new ResizeObserver(entries => {
      const top = panel?.getBoundingClientRect().top ?? 0
      let changed = false, correction = 0
      for (const entry of entries) {
        const row = entry.target as HTMLElement
        const key = row.dataset.rowKey!
        const rect = row.getBoundingClientRect()
        const delta = rect.height - (heights.current.get(key) ?? estimate)
        if (!delta || !rect.height) continue
        heights.current.set(key, rect.height)
        changed = true
        if (rect.bottom <= top) correction += delta
      }
      if (!changed) return
      measure(n => n + 1)
      // A jump to the estimated bottom can mount taller, wrapped names. Keep
      // the last row visible unless the user has already started moving up.
      if (end === keys.length && bottomScroll.current !== undefined &&
          (panel?.scrollTop ?? window.scrollY) >= bottomScroll.current - 1) {
        (panel || window).scrollTo(0, (panel || document.documentElement).scrollHeight)
      } else if (correction) (panel || window).scrollBy(0, correction)
    })
    for (const child of node.children) observer.observe(child)
    return () => observer.disconnect()
  }, [first, end, pinned, keys, windowed, estimate])

  useLayout(() => {
    // Forget departed resources. A long-lived on-call session may see many UIDs.
    if (!heights.current.size) return
    const active = new Set(keys)
    for (const key of heights.current.keys()) if (!active.has(key)) heights.current.delete(key)
  }, [keys])

  useLayout(() => {
    if (!restore) return
    const node = list.current!
    const row = anchor && Array.from(node.children).find(el => (el as HTMLElement).dataset.rowKey === anchor.uid)
    if (row && windowed) {
      // These heights are already included in the row's measured top. Seed
      // them before ResizeObserver runs so it doesn't compensate twice.
      for (const child of node.children) {
        heights.current.set((child as HTMLElement).dataset.rowKey!, child.getBoundingClientRect().height)
      }
      measure(n => n + 1)
    }
    const scroll = row ? window.scrollY + row.getBoundingClientRect().top - anchorTop : restore.scroll
    window.scrollTo(0, clampRestoredScroll(scroll, document.documentElement.scrollHeight - window.innerHeight))
    if (windowed) setViewport({ top: -node.getBoundingClientRect().top, height: window.innerHeight })
    onRestored?.()
  }, [restore, anchor, anchorTop, windowed, onRestored])

  const last = indices[indices.length - 1]
  return <ul className={className} ref={list}
    style={windowed ? { paddingTop: offsets[indices[0]], paddingBottom: offsets[items.length] - offsets[last + 1] } : undefined}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined) }}>
    {indices.map((index, i) => {
      const gap = i ? offsets[index] - offsets[indices[i - 1] + 1] : 0
      return <li key={keys[index]} data-row-key={keys[index]} aria-posinset={index + 1} aria-setsize={items.length}
        style={gap ? { marginTop: gap } : undefined} onFocus={() => setFocused(keys[index])}>
        {render(items[index])}
      </li>
    })}
  </ul>
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Icon } from '../companion/Icon'
import './preview.css'

// Keep the invitation in memory and pass it only to the normal pairing gate.
// Neither the preview URL nor any request URL should retain the bearer token.
const fragment = /^#pair=[A-Za-z0-9_-]{16,512}$/.test(window.location.hash) ? window.location.hash : ''
window.history.replaceState(null, '', window.location.pathname)
const companionURL = `/companion/${fragment}`

const sizes = [
  { label: 'Small phone', width: 360, height: 740 },
  { label: 'Medium phone', width: 390, height: 844 },
  { label: 'Large phone', width: 430, height: 932 },
]

function MobilePreview() {
  const [sizeIndex, setSizeIndex] = useState(1)
  const [landscape, setLandscape] = useState(false)
  const [fit, setFit] = useState(true)
  const [available, setAvailable] = useState({ width: 0, height: 0 })
  const stage = useRef<HTMLDivElement>(null)
  const offsets = useRef(new Map<string, { top: number; left: number }>())
  const preset = sizes[sizeIndex]
  const width = landscape ? preset.height : preset.width
  const height = landscape ? preset.width : preset.height
  const viewport = width + 'x' + height
  // Account for the phone border while preserving the actual CSS viewport.
  const scale = fit && available.width && available.height
    ? Math.max(0.1, Math.min(1, (available.width - 32) / (width + 12), (available.height - 32) / (height + 12)))
    : 1

  // Preserve the unscaled canvas position separately from the phone's
  // document state. Changing a preset must never recreate the iframe.
  useLayoutEffect(() => {
    const canvas = stage.current
    if (!canvas) return
    const offset = !fit ? offsets.current.get(viewport) : undefined
    canvas.scrollTo(offset ?? { top: 0, left: 0 })
  }, [fit, viewport])

  useEffect(() => {
    if (!stage.current) return
    const observer = new ResizeObserver(([entry]) => setAvailable({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(stage.current)
    return () => observer.disconnect()
  }, [])

  return <main className="preview">
    <header className="preview-header">
      <div className="preview-brand">
        <Icon name="pods" size={24} />
        <div><p>Kubikles Companion</p><h1>Mobile preview</h1></div>
      </div>
      <div className="preview-live" role="note">
        <Icon name="warning" size={18} />
        <div><strong>Live clusters</strong><p>Actions affect real clusters through the desktop app.</p></div>
      </div>
    </header>
    <nav className="preview-controls" aria-label="Preview controls">
      <label>Screen size<select value={sizeIndex} onChange={event => setSizeIndex(Number(event.target.value))}>
        {sizes.map((size, index) => <option key={size.width} value={index}>{size.label} · {size.width} × {size.height}</option>)}
      </select></label>
      <button type="button" aria-pressed={landscape} onClick={() => setLandscape(value => !value)}><Icon name="restart" size={17} />Rotate</button>
      <label className="preview-fit"><input type="checkbox" checked={fit} onChange={event => setFit(event.target.checked)} />Fit to window</label>
      <div className="preview-readout"><span>Screen simulation</span>
        <output aria-live="polite">{width} × {height} · {Math.round(scale * 100)}%</output>
      </div>
    </nav>
    <div className="preview-stage" ref={stage} onScroll={event => {
      if (fit) return
      const { scrollTop: top, scrollLeft: left } = event.currentTarget
      offsets.current.set(viewport, { top, left })
    }}>
      <div className="preview-frame-space" style={{ width: (width + 12) * scale, height: (height + 12) * scale }}>
        <div className="preview-phone" style={{ width, height, transform: `scale(${scale})` }}>
          <iframe title="Companion mobile view" src={companionURL} width={width} height={height} referrerPolicy="no-referrer" />
        </div>
      </div>
    </div>
    <footer className="preview-footer">
      <p>Touch, keyboard and network behavior depend on this browser.</p>
      <p>Keep Kubikles running. Reconnect through <strong>Link phone → Mobile preview</strong> on the desktop.</p>
    </footer>
  </main>
}

createRoot(document.getElementById('root')!).render(<MobilePreview />)

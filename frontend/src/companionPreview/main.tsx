import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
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
  const preset = sizes[sizeIndex]
  const width = landscape ? preset.height : preset.width
  const height = landscape ? preset.width : preset.height
  // Account for the phone border while preserving the actual CSS viewport.
  const scale = fit && available.width && available.height
    ? Math.max(0.1, Math.min(1, (available.width - 32) / (width + 12), (available.height - 32) / (height + 12)))
    : 1

  useEffect(() => {
    if (!stage.current) return
    const observer = new ResizeObserver(([entry]) => setAvailable({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(stage.current)
    return () => observer.disconnect()
  }, [])

  return <main className="preview">
    <header className="preview-header">
      <div><p className="preview-brand">Kubikles Companion</p><h1>Mobile preview</h1></div>
      <div className="preview-live"><strong>Live clusters</strong><p>Actions affect your real clusters through the running desktop app.</p></div>
    </header>
    <nav className="preview-controls" aria-label="Preview controls">
      <label>Screen size<select value={sizeIndex} onChange={event => setSizeIndex(Number(event.target.value))}>
        {sizes.map((size, index) => <option key={size.width} value={index}>{size.label} · {size.width} × {size.height}</option>)}
      </select></label>
      <button type="button" aria-pressed={landscape} onClick={() => setLandscape(value => !value)}>Rotate</button>
      <label className="preview-fit"><input type="checkbox" checked={fit} onChange={event => setFit(event.target.checked)} />Fit to window</label>
      <output aria-live="polite">{width} × {height} · {Math.round(scale * 100)}%</output>
    </nav>
    <div className="preview-stage" ref={stage}>
      <div className="preview-frame-space" style={{ width: (width + 12) * scale, height: (height + 12) * scale }}>
        <div className="preview-phone" style={{ width, height, transform: `scale(${scale})` }}>
          <iframe title="Companion mobile view" src={companionURL} width={width} height={height} referrerPolicy="no-referrer" />
        </div>
      </div>
    </div>
    <footer className="preview-footer">
      <p>Resize and rotate without losing your place. Touch, keyboard and network behavior still depend on your PC browser.</p>
      <p>To reconnect, open a new mobile preview from <strong>Link phone</strong> in Kubikles. Keep the desktop app running.</p>
    </footer>
  </main>
}

createRoot(document.getElementById('root')!).render(<MobilePreview />)

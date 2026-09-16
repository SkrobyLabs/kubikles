import { createRoot } from 'react-dom/client'
import './companion.css'

createRoot(document.getElementById('root')!).render(
  <main className="companion-placeholder">
    <h1>Kubikles Companion</h1>
    <p>Companion access is not enabled.</p>
    <p>Open Kubikles on your desktop to link a phone.</p>
  </main>,
)

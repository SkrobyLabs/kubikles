import { createRoot } from 'react-dom/client'
import { bundled, loadPluginRuntime, type PluginStatus } from '../../src/plugins/runtime'
import { pluginCatalog } from '../../src/plugins/catalog'
import { PluginHost } from '../../src/plugins/PluginHost'
import SidebarFooter from '../../src/components/layout/SidebarFooter'
import type { CompanionConfig, CompanionSession, CompanionTrustMetadata } from '../../src/components/companion/linkPhoneController'
import '../../src/index.css'

// Only the native bridge is simulated. The dialog, adapter, QR renderer and
// polling controller run unchanged. All addresses are documentation examples.
const query = new URLSearchParams(location.search)
const calls: string[] = []
const address = '192.0.2.20'
const saved = (host: string): CompanionTrustMetadata => ({
  label: 'Kubikles Companion d37f9cc141be9a30',
  leafHost: host,
  fingerprint: '0AD1762C98FAAEF9'.repeat(4),
  expiresAt: '2031-02-01T00:00:00Z',
})
let trust = query.has('saved') ? saved(address) : undefined
let running = query.has('running')
let connected = false
let sessions: CompanionSession[] = []
const pair = () => {
  const now = new Date().toISOString()
  sessions = [...sessions, { id: String(sessions.length), label: 'Test phone', browser: 'Safari', pairedAt: now, lastSeen: now }]
}
if (query.has('paired')) {
  pair()
  sessions[0].cookieExpiresAt = new Date(Date.now() + (query.has('soon') ? 4 : 400) * 86400000).toISOString()
}

const statusListeners = new Set<() => void>()
const notifyStatus = () => statusListeners.forEach(notify => notify())
const app = {
  GetCompanionStatus: async () => ({
    serverFingerprint: running ? 'AC67BE91'.repeat(8) : '', serverExpiresAt: '2030-01-01T00:00:00Z',
    desktopContext: 'test-desktop', managedCertificate: !!trust,
    enabled: running, connected: running && connected, bindAddress: running ? address + ':8443' : '',
    advertisedOrigin: running ? 'https://' + address + ':8443' : '',
  }),
  GetCompanionSetupInfo: async () => ({
    managedAvailable: !query.has('locked'),
    managedError: query.has('locked') ? 'Windows could not unlock this certificate.' : '',
    trust: trust || {},
    addresses: [
      { interface: 'Wi-Fi', address, label: 'Wi-Fi — ' + address },
      { interface: 'vEthernet (WSL)', address: '198.51.100.4', label: 'vEthernet (WSL) — 198.51.100.4' },
    ],
  }),
  ListCompanionSessions: async () => sessions,
  PrepareCompanionTrust: async (host: string) => {
    calls.push('prepare')
    if (host === 'bad') throw new Error('Choose a valid address.')
    return (trust = saved(host))
  },
  SelectCompanionTLSFile: async (field: string) => {
    calls.push('browse-' + field)
    if (query.has('cancelBrowse')) return ''
    return field === 'certificatePath' ? 'C:\\TLS Files\\phone.pem' : 'C:\\TLS Files\\phone-key.pem'
  },
  ResetCompanionTrust: async () => { calls.push('reset'); trust = undefined },
  ExportCompanionTrust: async (format: string) => { calls.push('export-' + format) },
  EnableCompanion: async (config: CompanionConfig) => {
    calls.push('start-' + config.certificateMode)
    if (query.has('portBusy')) throw new Error('Port 8443 is already in use.\n\nStop the other listener, then retry.\n\nDetails: bind failed')
    running = true
    notifyStatus()
  },
  DisableCompanion: async () => { calls.push('stop'); running = false; sessions = []; notifyStatus() },
  CreateCompanionInvitation: async () => {
    calls.push('invite')
    return { id: 'displayed-invitation', url: 'https://' + address + ':8443/companion/#pair=' + 'a'.repeat(43), expiresAt: new Date(Date.now() + (query.has('short') ? 1800 : 300_000)) }
  },
  CancelCompanionInvitation: async (id: string) => { calls.push('cancel-' + id) },
  RevokeCompanionSession: async (id: string) => { calls.push('revoke'); sessions = sessions.filter(s => s.id !== id) },
}
const clipboard = { SetText: async () => { calls.push('copy'); if (query.has('clipboardError')) throw Error('clipboard unavailable') } }
Object.assign(window, {
  kubikles: { app, clipboard, runtime: {
    Events: { OnMultiple: (name: string, dispatch: (event: { data: unknown[] }) => void) => {
      const notify = () => dispatch({ data: [] })
      if (name !== 'companion:status-changed') throw new Error('Unexpected listener')
      statusListeners.add(notify)
      return () => statusListeners.delete(notify)
    } },
    Browser: { OpenURL: () => { calls.push('preview') } },
  } },
  companionFixture: {
    calls, pair,
    listeners: () => statusListeners.size,
    connect(live: boolean) {
      connected = live
      if (live && sessions[0]) sessions[0].cookieExpiresAt = new Date(Date.now() + 400 * 86400000).toISOString()
      notifyStatus()
    },
  },
})

function TestAssistant() {
  return <button className="h-7 w-7" aria-label="AI Assistant" onClick={() => calls.push('ai')} />
}
const statuses: PluginStatus[] = []
if (!query.has('server')) {
  const enabled = !query.has('disabled')
  statuses.push({ apiVersion: 1, live: false, id: 'companion', name: 'Companion', active: enabled, enabled, description: '', readOnlyReason: '' })
}
if (query.has('ai')) {
  statuses.push({ apiVersion: 1, live: false, id: 'ai', name: 'AI Assistant', active: true, enabled: true, description: '', readOnlyReason: '' })
}

loadPluginRuntime(async () => statuses, {
  ...pluginCatalog, ai: bundled(async () => ({ default: { Footer: TestAssistant } })),
}).then(runtime => createRoot(document.getElementById('root')!).render(
  <PluginHost runtime={runtime}>
    <aside className="flex h-screen w-64 flex-col justify-end border-r border-border bg-surface">
      <SidebarFooter version="v1.2.3" copyVersion={() => calls.push('version')}
        openSettings={() => calls.push('settings')} openPerformance={() => calls.push('performance')}
        openDebug={query.has('debug') ? () => calls.push('debug') : undefined} />
    </aside>
  </PluginHost>
))

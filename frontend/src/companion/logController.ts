import { CompanionAPI, CompanionAPIError, type FetchLike } from './api'
import { LogSSEParser } from './logStream'
import type { APIError, PodContainer, PodLogFrame, PodLogHistory, ResourceDetail } from './types'
import type { ViewScope } from './navigation'

const maxLines = 2000
const maxBytes = 2 * 1024 * 1024

export type RetainedLogLine = { id: number; text: string; truncated: boolean }
export type LogState = { container?: string; previous: boolean; lines: RetainedLogLine[]; trimmed: number; phase: 'idle' | 'loading' | 'following' | 'ended' | 'error'; message?: string; following: boolean; gap: boolean; error?: APIError }
export type LogPorts = { fetcher?: FetchLike; validateSession?: () => Promise<boolean> }

/** Owns one viewer's operation generation and bounded in-memory text. */
export class LogController {
  private state: LogState = { previous: false, lines: [], trimmed: 0, phase: 'idle', following: false, gap: false }
  private listeners = new Set<(state: LogState) => void>()
  private operation = 0
  private abort?: AbortController
  private scope?: ViewScope
  private detail?: ResourceDetail
  private nextID = 1
  private retainedBytes = 0
  private batch: PodLogFrame[] = []
  private queuedChars = 0
  private frame?: number
  private readonly encoder = new TextEncoder()
  private readonly fetcher: FetchLike
  private readonly validateSession: () => Promise<boolean>

  constructor(private readonly api: CompanionAPI, ports: LogPorts = {}) {
    this.fetcher = ports.fetcher || fetch
    this.validateSession = ports.validateSession || (async () => false)
  }
  subscribe(listener: (state: LogState) => void) { this.listeners.add(listener); listener(this.state); return () => { this.listeners.delete(listener) } }
  snapshot() { return this.state }

  open(detail: ResourceDetail, scope: ViewScope, initialContainer?: string, previous = false) {
    this.cancel()
    this.detail = detail; this.scope = scope
    const container = initialContainer ? (this.available(initialContainer) ? initialContainer : undefined) : defaultContainer(detail.pod?.containers || [])
    this.replace({ container, previous, lines: [], trimmed: 0, phase: 'loading', following: false, gap: false, message: undefined, error: undefined })
    if (container) void this.history(container, previous)
    else {
      const message = initialContainer ? 'The selected container is no longer available. Choose another container.' : 'No container logs are available for this pod.'
      this.replace({ phase: 'error', message, error: { code: 'container_unavailable', message, retryable: false } })
    }
  }
  select(container: string) {
    if (!this.detail || !this.scope?.isCurrent() || !this.available(container)) return
    this.cancel()
    this.replace({ container, lines: [], trimmed: 0, phase: 'loading', following: false, gap: false, message: undefined, error: undefined })
    void this.history(container, this.state.previous)
  }
  setPrevious(previous: boolean) {
    const container = this.state.container
    if (!container || !this.detail || !this.scope?.isCurrent() || this.state.previous === previous) return
    this.cancel()
    this.replace({ previous, lines: [], trimmed: 0, phase: 'loading', following: false, gap: false, message: undefined, error: undefined })
    void this.history(container, previous)
  }
  start() {
    const container = this.state.container
    if (!container || !this.detail || !this.scope?.isCurrent() || this.state.previous || this.state.following) return
    this.cancel()
    this.replace({ lines: [], trimmed: 0, phase: 'loading', following: true, gap: true, message: 'Live logs can have gaps or overlap after a restart.', error: undefined })
    void this.follow(container)
  }
  stop() {
    if (this.current(this.operation)) this.flush()
    this.cancel()
    if (this.state.following) this.replace({ following: false, phase: 'idle', message: 'Live follow stopped.' })
  }
  clear() { this.cancel(); this.detail = undefined; this.scope = undefined; this.nextID = 1; this.replace({ container: undefined, previous: false, lines: [], trimmed: 0, phase: 'idle', following: false, gap: false, message: undefined, error: undefined }) }
  dispose() { this.clear(); this.listeners.clear() }

  private async history(container: string, previous: boolean) {
    const operation = this.begin()
    try {
      const data = await this.api.request<PodLogHistory>('GET', '/companion/api/v1/pods/logs', { query: this.query(container, previous), signal: this.abort!.signal })
      if (!this.current(operation)) return
      this.addText(data.text, data.lastLineTruncated)
      this.replace({ phase: 'idle', following: false, gap: data.truncated, message: data.truncated ? 'Showing up to 200 recent lines or 1 MiB.' : undefined })
    } catch (error) { this.fail(operation, error) }
  }
  private async follow(container: string) {
    const operation = this.begin()
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    try {
      // Native fetch rejects a LogController as its receiver in browsers.
      const fetcher = this.fetcher
      const response = await fetcher(`/companion/api/v1/pods/logs?${new URLSearchParams({ ...this.query(container), follow: 'true' }).toString()}`, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: this.abort!.signal, headers: { Accept: 'text/event-stream' } })
      if (!this.current(operation)) return
      if (response.status === 401) {
        this.replace({ phase: 'ended', following: false, message: 'Log access ended. Checking your session…' })
        await this.validateSession()
        return
      }
      if (!response.ok || !response.body) throw new CompanionAPIError(response.status, { code: 'cluster_unavailable', message: 'Log stream is unavailable', retryable: response.status >= 500 })
      this.replace({ phase: 'following', following: true })
      reader = response.body.getReader()
      const parser = new LogSSEParser()
      for (;;) {
        const item = await reader.read()
        if (!this.current(operation)) { await reader.cancel(); return }
        for (const event of parser.push(item.value ?? new Uint8Array(), item.done)) {
          if (!this.current(operation)) return
          if (event.type === 'log') {
            this.batch.push(event.data)
            this.queuedChars += event.data.text.length
            if (this.batch.length >= 512 || this.queuedChars >= 128 * 1024) this.flush()
            continue
          }
          this.flush()
          if (event.type === 'status') this.replace({ phase: event.data.state === 'ended' ? 'ended' : 'following', following: event.data.state !== 'ended', message: event.data.message })
          else this.replace({ phase: 'error', following: false, error: event.data, message: event.data.message })
        }
        if (item.done) break
        if (this.batch.length && this.frame === undefined) {
          if (typeof requestAnimationFrame === 'undefined') this.flush()
          else this.frame = requestAnimationFrame(() => { if (this.current(operation)) this.flush() })
        }
      }
      this.flush()
      if (this.current(operation) && this.state.phase === 'following') this.replace({ phase: 'ended', following: false, message: 'The log stream ended. Start again to refresh.' })
    } catch (error) {
      if (reader && this.current(operation)) {
        this.flush()
        try { await reader.cancel() } catch { /* the request abort below still releases the stream */ }
        this.abort?.abort()
        if (operation === this.operation && this.scope?.isCurrent()) {
          const apiError = error instanceof CompanionAPIError ? error : { code: 'transport_error', message: 'Log stream cannot be reached.', retryable: true }
          this.replace({ phase: 'error', following: false, error: apiError, message: apiError.message })
        }
        return
      }
      this.fail(operation, error)
    }
  }
  private query(container: string, previous = false): Record<string, string> {
    const identity = this.scope!.identity
    return { context: identity.context, namespace: identity.namespace, name: identity.name, uid: identity.uid, container, follow: 'false', previous: String(previous) }
  }
  private begin() {
    this.cancel()
    const controller = new AbortController()
    this.abort = controller
    const parent = this.scope!.signal
    const abort = () => controller.abort()
    parent.addEventListener('abort', abort, { once: true, signal: controller.signal })
    return ++this.operation
  }
  private cancel() {
    this.operation++
    this.abort?.abort()
    this.abort = undefined
    this.resetBatch()
  }
  private resetBatch() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame)
    this.frame = undefined
    this.batch = []
    this.queuedChars = 0
  }
  private flush() {
    if (!this.batch.length) return
    const frames = this.batch
    this.resetBatch()
    this.addLines(frames)
  }
  private current(operation: number) { return operation === this.operation && !this.abort?.signal.aborted && !!this.scope?.isCurrent() }
  private available(name: string) { return this.detail?.pod?.containers.some(container => container.name === name) || false }
  private fail(operation: number, error: unknown) {
    if (!this.current(operation) || (error instanceof DOMException && error.name === 'AbortError')) return
    const apiError = error instanceof CompanionAPIError ? error : { code: 'transport_error', message: 'Log stream cannot be reached.', retryable: true }
    this.replace({ phase: 'error', following: false, error: apiError, message: apiError.message })
  }
  private addText(text: string, lastLineTruncated = false) {
    if (!text) return
    const values = text.split('\n')
    if (values[values.length - 1] === '') values.pop()
    this.addLines(values, lastLineTruncated)
  }
  private addLines(values: string[] | PodLogFrame[], lastLineTruncated = false) {
    // Count a line only on insertion and eviction. Re-encoding up to 2 MiB
    // on every streamed line was particularly costly on phones.
    const lines = [...this.state.lines]
    let trimmed = this.state.trimmed
    const skip = Math.max(0, values.length - maxLines)
    trimmed += skip
    this.nextID += skip
    let gap = this.state.gap
    for (let i = skip; i < values.length; i++) {
      const line = values[i]
      const text = typeof line === 'string' ? line : line.text
      const cut = typeof line === 'string' ? lastLineTruncated && i === values.length - 1 : line.truncated
      gap ||= cut
      lines.push({ id: this.nextID++, text, truncated: cut })
      this.retainedBytes += this.encoder.encode(text).byteLength + 1
    }
    let remove = 0
    while (lines.length - remove > maxLines || this.retainedBytes > maxBytes) {
      this.retainedBytes -= this.encoder.encode(lines[remove++].text).byteLength + 1
    }
    this.replace({ lines: remove ? lines.slice(remove) : lines, trimmed: trimmed + remove, gap: gap || !!(skip + remove) })
  }
  private replace(update: Partial<LogState>) {
    if (update.lines?.length === 0) this.retainedBytes = 0
    this.state = { ...this.state, ...update }
    this.listeners.forEach(listener => listener(this.state))
  }
}

export function defaultContainer(containers: PodContainer[]) { return containers.find(container => !container.init)?.name || containers[0]?.name }

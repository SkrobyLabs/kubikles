import { describe, expect, it, vi } from 'vitest'
import { CompanionAPI } from './api'
import { defaultContainer, LogController } from './logController'
import { ScopeManager } from './navigation'
import type { ResourceDetail } from './types'

const detail: ResourceDetail = { identity: { context: 'ctx', group: '', version: 'v1', resource: 'pods', namespace: 'ns', name: 'pod', uid: 'uid', resourceVersion: '1' }, kind: { group: '', version: 'v1', resource: 'pods', kind: 'Pod', label: 'Pods', namespaced: true }, metadata: { name: 'pod', namespace: 'ns', uid: 'uid', resourceVersion: '1', creationTimestamp: '' }, pod: { phase: 'Running', ready: { ready: 1, total: 1 }, restarts: 0, containers: [{ name: 'main', image: 'x', init: false, ready: true, restarts: 0 }, { name: 'init', image: 'x', init: true, ready: false, restarts: 0, state: { terminated: {} } }] } }
const response = (data: unknown) => new Response(JSON.stringify({ data }), { headers: { 'Content-Type': 'application/json' } })

describe('companion log controller', () => {
  it('keeps a long line intact and never marks a whole bounded history as cut', async () => {
    const long = 'a'.repeat(70_000) + ' tail'
    const api = new CompanionAPI(async input => response({
      text: 'first\n' + long + '\nlast', truncated: true,
      lastLineTruncated: String(input).includes('container=init'),
    }))
    const controller = new LogController(api)
    controller.open(detail, new ScopeManager().replace(1, detail.identity))
    await tick()
    expect(controller.snapshot().lines.map(line => line.truncated)).toEqual([false, false, false])
    expect(controller.snapshot().lines[1].text).toBe(long)
    expect(controller.snapshot().gap).toBe(true)
    controller.select('init')
    await tick()
    expect(controller.snapshot().lines.map(line => line.truncated)).toEqual([false, false, true])
  })

  it('distinguishes empty logs from a blank line and keeps multiline history readable', async () => {
    let text = ''
    const api = new CompanionAPI(async () => response({ text, truncated: false }))
    const controller = new LogController(api)
    controller.open(detail, new ScopeManager().replace(1, detail.identity))
    await tick()
    expect(controller.snapshot().lines).toEqual([])
    text = 'one\n\ntwo\n'
    controller.select('main')
    await tick()
    expect(controller.snapshot().lines.map(line => line.text)).toEqual(['one', '', 'two'])
  })
  it('resets its byte budget on container change and counts UTF-8 bytes while trimming', async () => {
    const line = 'é'.repeat(32 * 1024)
    const api = new CompanionAPI(async input => response({
      text: String(input).includes('container=init') ? 'setup' : Array(34).fill(line).join('\n'),
      truncated: false,
    }))
    const controller = new LogController(api)
    controller.open(detail, new ScopeManager().replace(1, detail.identity))
    await tick()
    expect(controller.snapshot().trimmed).toBe(3)
    expect(controller.snapshot().lines).toHaveLength(31)
    controller.select('init')
    await tick()
    expect(controller.snapshot()).toMatchObject({ trimmed: 0, container: 'init', lines: [{ text: 'setup' }] })
  })
  it('ignores repeat start activations and never follows a departed view', async () => {
    let streams = 0
    const scopes = new ScopeManager()
    const controller = new LogController(new CompanionAPI(async () => response({ text: 'history', truncated: false })), {
      fetcher: async function (this: unknown) {
        if (this === undefined) streams++
        return new Response('')
      },
    })
    controller.open(detail, scopes.replace(1, detail.identity))
    await tick()
    controller.start()
    controller.start()
    await tick()
    expect(streams).toBe(1)
    expect(controller.snapshot().following).toBe(false)
    scopes.invalidate()
    controller.start()
    expect(streams).toBe(1)
  })
  it('selects a regular container first and accepts init/terminated containers', () => {
    expect(defaultContainer(detail.pod!.containers)).toBe('main')
    expect(defaultContainer([detail.pod!.containers[1]])).toBe('init')
  })
  it('publishes a burst once, keeps per-line truncation and ignores queued lines after a container change', async () => {
    const frames = new Map<number, FrameRequestCallback>()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(1, callback); return 1 })
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => frames.delete(handle))
    try {
      let source!: ReadableStreamDefaultController<Uint8Array>
      const stream = new ReadableStream<Uint8Array>({ start(controller) { source = controller } })
      const controller = new LogController(new CompanionAPI(async () => response({ text: 'history', truncated: false })),
        { fetcher: async () => new Response(stream) })
      controller.open(detail, new ScopeManager().replace(1, detail.identity))
      await tick()
      controller.start()
      await tick()
      const updates: number[] = []
      controller.subscribe(state => updates.push(state.lines.length))
      const encoder = new TextEncoder()
      const frame = (i: number) => 'event: log\ndata: ' + JSON.stringify({ text: String(i), truncated: i === 7 }) + '\n\n'
      source.enqueue(encoder.encode(Array.from({ length: 300 }, (_, i) => frame(i)).join('')))
      source.enqueue(encoder.encode(frame(300)))
      await tick()
      expect(updates).toEqual([0])
      frames.get(1)!(0)
      expect(updates).toEqual([0, 301])
      expect(controller.snapshot().lines.filter(line => line.truncated).map(line => line.text)).toEqual(['7'])
      source.enqueue(encoder.encode(frame(301)))
      await tick()
      const oldFrame = frames.get(1)!
      controller.select('init')
      await tick()
      expect(frames.size).toBe(0)
      oldFrame(1)
      expect(controller.snapshot().lines.map(line => line.text)).toEqual(['history'])
      source.close()
    } finally { vi.unstubAllGlobals() }
  })
  it('keeps a bounded, stable-id log ring and stop retains visible output', async () => {
    const api = new CompanionAPI(async () => response({ text: Array.from({ length: 2001 }, (_, i) => String(i)).join('\n'), truncated: false }))
    const scope = new ScopeManager().replace(1, detail.identity)
    const controller = new LogController(api)
    controller.open(detail, scope)
    await tick()
    expect(controller.snapshot()).toMatchObject({ phase: 'idle' })
    expect(controller.snapshot().lines).toHaveLength(2000)
    expect(controller.snapshot().lines[0].id).toBe(2)
    controller.stop()
    expect(controller.snapshot().lines).toHaveLength(2000)
  })
  it('ignores history completing after its scope is replaced', async () => {
    let resolve!: (value: Response) => void
    const api = new CompanionAPI(() => new Promise<Response>(done => { resolve = done }))
    const scopes = new ScopeManager()
    const controller = new LogController(api)
    controller.open(detail, scopes.replace(1, detail.identity))
    scopes.replace(2, { ...detail.identity, uid: 'new' })
    resolve(response({ text: 'old', truncated: false }))
    await tick()
    expect(controller.snapshot().lines).toEqual([])
  })
  it('container switching aborts the old request and only publishes the current container', async () => {
    let resolveFirst!: (value: Response) => void
    let count = 0
    const api = new CompanionAPI(() => ++count === 1 ? new Promise<Response>(done => { resolveFirst = done }) : Promise.resolve(response({ text: 'init-log', truncated: false })))
    const controller = new LogController(api)
    controller.open(detail, new ScopeManager().replace(1, detail.identity))
    controller.select('init')
    resolveFirst(response({ text: 'main-log', truncated: false }))
    await tick()
    expect(controller.snapshot().container).toBe('init')
    expect(controller.snapshot().lines.map(line => line.text)).toEqual(['init-log'])
  })
  it('never substitutes another container when a selected previous instance is unavailable', () => {
    const fetcher = vi.fn()
    const controller = new LogController(new CompanionAPI(fetcher))
    controller.open(detail, new ScopeManager().replace(1, detail.identity), 'no-longer-present', true)
    expect(controller.snapshot()).toMatchObject({ previous: true, phase: 'error', error: { code: 'container_unavailable' } })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('uses bounded previous history and never starts a follow stream for it', async () => {
    const requests: string[] = []
    const api = new CompanionAPI(async input => { requests.push(String(input)); return response({ text: 'previous', truncated: false }) })
    const controller = new LogController(api, { fetcher: async () => { throw new Error('previous history must not follow') } })
    controller.open(detail, new ScopeManager().replace(1, detail.identity))
    await tick()
    controller.setPrevious(true)
    await tick()
    controller.start()
    expect(controller.snapshot()).toMatchObject({ previous: true, following: false, phase: 'idle' })
    const query = new URL(requests[requests.length - 1], 'https://test').searchParams
    expect(query.get('previous')).toBe('true')
    expect(query.get('follow')).toBe('false')
  })
  it('does not render a raw-stream 401 and asks the current session to validate', async () => {
    let validations = 0
    const api = new CompanionAPI(async () => response({ text: '', truncated: false }))
    const controller = new LogController(api, { fetcher: async () => new Response('', { status: 401 }), validateSession: async () => { validations++; return false } })
    controller.open(detail, new ScopeManager().replace(1, detail.identity))
    await tick()
    controller.start()
    await tick()
    expect(validations).toBe(1)
    expect(controller.snapshot().following).toBe(false)
    expect(controller.snapshot().lines).toEqual([])
  })

  it.each([
    ['malformed', 'event: log\ndata: nope\n\n'],
    ['oversized', `event: log\ndata: ${'x'.repeat(512 * 1024 + 1)}\n\n`],
  ])('cancels and aborts a live stream after a %s frame', async (_name, frame) => {
    let source!: ReadableStreamDefaultController<Uint8Array>
    let cancelled = 0
    let signal!: AbortSignal
    const stream = new ReadableStream<Uint8Array>({ start(controller) { source = controller }, cancel() { cancelled++ } })
    const api = new CompanionAPI(async () => response({ text: '', truncated: false }))
    const controller = new LogController(api, { fetcher: async (_input, init) => { signal = init!.signal as AbortSignal; return new Response(stream) } })
    controller.open(detail, new ScopeManager().replace(1, detail.identity))
    await tick()
    controller.start()
    await tick()
    source.enqueue(new TextEncoder().encode(frame))
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('error'))
    expect(cancelled).toBe(1)
    expect(signal.aborted).toBe(true)
  })
})

async function tick() { await new Promise<void>(resolve => setTimeout(resolve, 0)) }

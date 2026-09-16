import type { APIError, PodLogFrame, PodLogStatus } from './types'

export type LogStreamEvent =
  | { type: 'log'; data: PodLogFrame }
  | { type: 'status'; data: PodLogStatus }
  | { type: 'error'; data: APIError }

const maxFrame = 512 * 1024

/** Incrementally parses the small, server-owned SSE vocabulary used for logs. */
export class LogSSEParser {
  private text = ''
  private readonly decoder = new TextDecoder()

  push(chunk: Uint8Array, complete = false): LogStreamEvent[] {
    this.text += this.decoder.decode(chunk, { stream: !complete })
    if (this.text.length > maxFrame && !/\r?\n\r?\n/.test(this.text)) throw new Error('log stream frame is too large')
    const events: LogStreamEvent[] = []
    for (;;) {
      const end = this.text.search(/\r?\n\r?\n/)
      if (end < 0) break
      const frame = this.text.slice(0, end)
      this.text = this.text.slice(end + (this.text[end] === '\r' ? 4 : 2))
      if (frame.length > maxFrame) throw new Error('log stream frame is too large')
      const event = parseFrame(frame)
      if (event) events.push(event)
    }
    return events
  }
}

function parseFrame(frame: string): LogStreamEvent | undefined {
  let type = ''
  const data: string[] = []
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith(':')) continue
    if (line.startsWith('event:')) type = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
  }
  if (type !== 'log' && type !== 'status' && type !== 'error') return undefined
  let value: unknown
  try { value = JSON.parse(data.join('\n')) } catch { throw new Error('log stream contains an invalid frame') }
  if (!value || typeof value !== 'object') throw new Error('log stream contains an invalid frame')
  if (type === 'log' && typeof (value as PodLogFrame).text === 'string' && typeof (value as PodLogFrame).truncated === 'boolean') return { type, data: value as PodLogFrame }
  if (type === 'status' && ((value as PodLogStatus).state === 'streaming' || (value as PodLogStatus).state === 'ended') && typeof (value as PodLogStatus).message === 'string') return { type, data: value as PodLogStatus }
  if (type === 'error' && typeof (value as APIError).code === 'string' && typeof (value as APIError).message === 'string' && typeof (value as APIError).retryable === 'boolean') return { type, data: value as APIError }
  throw new Error('log stream contains an invalid frame')
}

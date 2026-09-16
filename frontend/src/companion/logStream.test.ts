import { describe, expect, it } from 'vitest'
import { LogSSEParser } from './logStream'

const bytes = (value: string) => new TextEncoder().encode(value)

describe('companion log SSE parser', () => {
  it('parses CRLF, escaped text, and UTF-8 split at every byte', () => {
    const source = 'event: log\r\ndata: {"text":"hello 😀\\n<em>","truncated":false}\r\n\r\nevent: status\r\ndata: {"state":"ended","message":"done"}\r\n\r\n'
    for (let split = 1; split < bytes(source).length; split++) {
      const parser = new LogSSEParser()
      const data = bytes(source)
      const events = [...parser.push(data.slice(0, split)), ...parser.push(data.slice(split), true)]
      expect(events).toEqual([{ type: 'log', data: { text: 'hello 😀\n<em>', truncated: false } }, { type: 'status', data: { state: 'ended', message: 'done' } }])
    }
  })
  it('ignores unknown frames and safely rejects malformed or oversized known frames', () => {
    expect(new LogSSEParser().push(bytes('event: heartbeat\ndata: {}\n\n'))).toEqual([])
    expect(() => new LogSSEParser().push(bytes('event: log\ndata: nope\n\n'))).toThrow('invalid frame')
    expect(() => new LogSSEParser().push(bytes('event: log\ndata: ' + 'x'.repeat(512 * 1024 + 1)))).toThrow('too large')
  })
})

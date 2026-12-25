import { memo, useState, type CSSProperties, type ReactNode } from 'react'
import type { RetainedLogLine } from './logController'

// The first 16 terminal colors are theme-dependent. Use a palette for the dark log pane.
const palette = [
  '#141b26', '#ff7979', '#70d98f', '#efc86b', '#79aaff', '#d598ed', '#67d8db', '#c9d5e6',
  '#8496ae', '#ffaaa6', '#a2f5b3', '#ffe594', '#a5caff', '#efbaff', '#a1f5f6', '#ffffff',
]
const cube = [0, 95, 135, 175, 215, 255]

function indexedColor(index: number) {
  if (!Number.isInteger(index) || index < 0 || index > 255) return undefined
  if (index < 16) return palette[index]
  if (index >= 232) {
    const gray = 8 + (index - 232) * 10
    return 'rgb(' + [gray, gray, gray].join(', ') + ')'
  }
  const n = index - 16
  return 'rgb(' + [cube[Math.floor(n / 36)], cube[Math.floor(n / 6) % 6], cube[n % 6]].join(', ') + ')'
}

// Accept raw CSI and color codes escaped by a log serializer. Discard other terminal
// commands, including OSC hyperlink targets. Only text reaches React as content.
const escapeSequence = /(?:\x1b\[|\x9b|\\(?:u001[bB]|x1[bB]|033)\[)([0-9;:]*)m|(?:\x1b\[|\x9b)[0-?]*[ -/]*(?:[@-~]|$)|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g

function applyColors(style: CSSProperties, params: string) {
  const codes = params.replace(/:2::/g, ':2:').split(/[;:]/).map(Number)
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]
    if (code === 0) style = {}
    else if (code === 1 || code === 22) style.fontWeight = code === 1 ? 'bold' : undefined
    else if (code === 3 || code === 23) style.fontStyle = code === 3 ? 'italic' : undefined
    else if (code === 4 || code === 24) style.textDecoration = code === 4 ? 'underline' : undefined
    else if (code === 39) style.color = undefined
    else if (code === 49) style.backgroundColor = undefined
    else if (code >= 30 && code <= 37) style.color = palette[code - 30]
    else if (code >= 40 && code <= 47) style.backgroundColor = palette[code - 40]
    else if (code >= 90 && code <= 97) style.color = palette[code - 90 + 8]
    else if (code >= 100 && code <= 107) style.backgroundColor = palette[code - 100 + 8]
    else if (code === 38 || code === 48) {
      const property = code === 38 ? 'color' : 'backgroundColor'
      const mode = codes[++i]
      if (mode === 5) {
        const color = indexedColor(codes[++i])
        if (color) style[property] = color
      } else if (mode === 2) {
        const rgb = codes.slice(i + 1, i + 4)
        if (rgb.length === 3 && rgb.every(value => value <= 255)) style[property] = 'rgb(' + rgb.join(', ') + ')'
        i += 3
      }
    }
  }
  return style
}

function renderLogText(text: string) {
  if (!/[\x1b\x9b\\]/.test(text)) return text
  const parts: ReactNode[] = []
  let style: CSSProperties = {}
  let start = 0
  function append(end: number) {
    if (end === start) return
    const value = text.slice(start, end)
    parts.push(Object.values(style).some(Boolean) ? <span key={start} style={{ ...style }}>{value}</span> : value)
  }
  for (const match of text.matchAll(escapeSequence)) {
    // Bound DOM growth even when an expanded line changes color on every character.
    if (parts.length >= 64) {
      parts.push(text.slice(start).replace(escapeSequence, ''))
      return parts
    }
    append(match.index)
    if (match[1] !== undefined && match[1].length <= 128) style = applyColors(style, match[1])
    start = match.index + match[0].length
  }
  append(text.length)
  return parts
}

// Count visible text so a color sequence, OSC target or emoji is never cut in half.
const previewLength = 512
function previewEnd(text: string) {
  if (text.length <= previewLength) return text.length
  let end = previewLength
  if (/[\x1b\x9b\\]/.test(text)) {
    for (const match of text.matchAll(escapeSequence)) {
      if (match.index! > end) break
      end += match[0].length
    }
  }
  return /[\uD800-\uDBFF]/.test(text[end - 1]) ? end + 1 : end
}

function ExpandableText({ text, end }: { text: string; end: number }) {
  const [expanded, setExpanded] = useState(false)
  return <>
    {renderLogText(expanded ? text : text.slice(0, end))}{' '}
    <button type="button" className="companion-log-toggle" aria-expanded={expanded}
      title={expanded ? 'Collapse log line' : 'Expand log line'} onClick={() => setExpanded(value => !value)}>
      {expanded ? '[collapse line]' : '[line truncated]'}
    </button>
  </>
}

// Keep expansion local to the retained line. Incoming frames neither reset it
// nor force the rest of the log to be parsed again.
export const LogLine = memo(function LogLine({ line }: { line: RetainedLogLine }) {
  const end = previewEnd(line.text)
  return <span data-log-id={line.id}>
    {end < line.text.length ? <ExpandableText text={line.text} end={end} /> : renderLogText(line.text)}
    {line.truncated ? <span className="companion-log-limit"> [log limit reached]</span> : null}{'\n'}
  </span>
})

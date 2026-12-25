import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CompanionAPI } from './api'
import { LogLine } from './LogLine'
import { LogsView } from './LogsView'
import { ScopeManager } from './navigation'
import type { ResourceDetail } from './types'

const detail: ResourceDetail = { identity: { context: 'ctx', group: '', version: 'v1', resource: 'pods', namespace: 'ns', name: '<pod>', uid: 'uid', resourceVersion: '1' }, kind: { group: '', version: 'v1', resource: 'pods', kind: 'Pod', label: 'Pods', namespaced: true }, metadata: { name: '<pod>', namespace: 'ns', uid: 'uid', resourceVersion: '1', creationTimestamp: '' }, pod: { phase: 'Running', ready: { ready: 1, total: 1 }, restarts: 0, containers: [{ name: 'main', image: 'x', init: false, ready: true, restarts: 0 }, { name: 'setup', image: 'x', init: true, ready: false, restarts: 0 }] } }

describe('companion logs view', () => {
  it('renders a full-screen viewer with labelled selection and controls', () => {
    const api = new CompanionAPI(async () => new Response(JSON.stringify({ data: { text: '<b>log</b>\\u001b[31m', truncated: false } }), { headers: { 'Content-Type': 'application/json' } }))
    const html = renderToStaticMarkup(<LogsView detail={detail} scope={new ScopeManager().replace(1, detail.identity)} api={api} validateSession={async () => true} onBack={() => {}} />)
    expect(html).toContain('aria-label="Back to pod details"')
    expect(html).toContain('aria-label="Log container"')
    expect(html).toContain('Start follow')
    expect(html).not.toContain('Stop follow')
    expect(html).toContain('Previous container')
    expect(html).toContain('Wrap lines')
    expect(html).toContain('Jump to latest')
    expect(html).toContain('&lt;pod&gt;')
    expect(html).not.toContain('<pod>')
  })
})

describe('mobile log lines', () => {
  function render(text: string, truncated = false) {
    return renderToStaticMarkup(<LogLine line={{ id: 7, text, truncated }} />)
  }

  it('keeps plain text, markup and truncation markers outside terminal styling', () => {
    expect(render('[31m <img> &')).toBe('<span data-log-id="7">[31m &lt;img&gt; &amp;\n</span>')
    expect(render('\x1b[32m<b>ok</b>', true)).toContain('>&lt;b&gt;ok&lt;/b&gt;</span><span class="companion-log-limit"> [log limit reached]</span>')
    expect(render('next')).toBe('<span data-log-id="7">next\n</span>')
  })

  it('offers expansion only for hidden text and keeps the preview boundary intact', () => {
    const text = 'a'.repeat(511) + '\x1b[31m😀' + 'after the preview'
    const html = render(text)
    expect(html).toContain('color:#ff7979">😀</span>')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('[line truncated]')
    expect(html).not.toContain('after the preview')
    expect(render('ok', true)).not.toContain('button')
  })

  it('applies combined styles and selective resets to subsequent text only', () => {
    const html = render('\x1b[1;31;104ma\x1b[22;39mb\x1b[49mc\x1b[93md\x1b[me')
    expect(html).toContain('font-weight:bold;color:#ff7979;background-color:#a5caff">a</span>')
    expect(html).toContain('<span style="background-color:#a5caff">b</span>c')
    expect(html).toContain('<span style="color:#ffe594">d</span>e\n')
  })

  it('supports padded indexed, grayscale and RGB colors in raw or serialized logs', () => {
    const html = render('\\u001b[38;5;0196mred\\x1B[48;5;255mwhite\\033[0m\x9b38:2::1:20:200mblue')
    expect(html).toContain('color:rgb(255, 0, 0)">red')
    expect(html).toContain('background-color:rgb(238, 238, 238)">white')
    expect(html).toContain('color:rgb(1, 20, 200)">blue')
  })

  it('discards terminal commands, incomplete colors and link targets while retaining labels', () => {
    const html = render('\x1b[2K\x1b[38;5m\x1b[48;2;256;0;0m\x1b]8;;https://example.org\x07link\x1b]8;;\x1b\\\x1b[31')
    expect(html).toBe(render('link'))
  })

  it('bounds markup while preserving all text when a line changes style repeatedly', () => {
    const html = render('\x1b[31mx\x1b[0m'.repeat(500))
    expect(html.match(/style=/g)!.length).toBeLessThanOrEqual(64)
    expect(html.replace(/<[^>]+>/g, '')).toBe('x'.repeat(500) + '\n')
  })
})

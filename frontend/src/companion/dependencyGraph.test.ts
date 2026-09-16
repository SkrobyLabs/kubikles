import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const directory = new URL('.', import.meta.url)
const sources = readdirSync(directory).filter(file => /\.(?:ts|tsx)$/.test(file) && !file.endsWith('.test.ts') && !file.endsWith('.test.tsx'))

describe('companion production boundary', () => {
  it('has no desktop runtime, provider, Wails, or Monaco dependency', () => {
    const graph = sources.map(file => ({ file, source: readFileSync(new URL(file, directory), 'utf8') }))
    const imports = graph.flatMap(({ file, source }) => [...source.matchAll(/^import(?:\s+type)?[\s\S]*?from\s+['"]([^'"]+)['"]/gm)].map(match => `${file}:${match[1]}`))
    expect(imports.some(entry => /wailsjs|monaco|providers/i.test(entry.split(':').slice(1).join(':')))).toBe(false)
    expect(graph.map(entry => entry.source).join('\n')).not.toMatch(/wailsjs|@monaco-editor|DesktopProvider/)
  })

  it('keeps the portrait shell constrained with accessible 44px controls and wrapped details', () => {
    const css = readFileSync(new URL('./companion.css', directory), 'utf8')
    expect(css).toContain('overflow-x: hidden')
    expect(css).toContain('min-height: 44px')
    expect(css).toContain('overflow-wrap: anywhere')
    expect(css).toContain('white-space: pre-wrap')
  })
})

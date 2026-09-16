import { describe, expect, it } from 'vitest'
import { restoreListAfterPop } from './CompanionApp'

const route = { view: 'list' as const, context: 'ctx', group: '', version: 'v1', resource: 'pods', namespace: 'ns' }

describe('CompanionApp history recovery', () => {
  it('validates and reloads a list before restoring its saved search and scroll on browser Back', async () => {
    const calls: string[] = []
    await restoreListAfterPop(
      route,
      { route, list: { search: 'new', scroll: 240 } },
      async () => { calls.push('session'); return true },
      async restored => { calls.push(`list:${restored.context}`) },
      list => calls.push(`restore:${list?.search}:${list?.scroll}`),
    )
    expect(calls).toEqual(['session', 'list:ctx', 'restore:new:240'])
  })

  it('does not reload or restore a list when its session gate is closed', async () => {
    const calls: string[] = []
    await restoreListAfterPop(route, { route, list: { search: 'new', scroll: 240 } }, async () => false, async () => { calls.push('list') }, () => calls.push('restore'))
    expect(calls).toEqual([])
  })
})

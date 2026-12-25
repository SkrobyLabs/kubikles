import type { Page } from '@playwright/test'

export type Simulation = { requests: string[]; posts: number; resourceCalls: number }
type Options = { failResources?: boolean; delayDetail?: boolean; revokeResources?: boolean; unknownEviction?: boolean; unknownAction?: boolean }

/** Configures the local browser-harness server without intercepting page traffic. */
export async function installCompanionSimulation(page: Page, options: Options = {}) {
  const id = `simulation-${Date.now()}-${Math.random().toString(36).slice(2)}`
  await page.addInitScript(() => {
    // The fixture server deliberately has no session event source. Owner
    // controller tests cover event delivery; this simulation covers browser
    // navigation against the shipped bundle and deterministic HTTP DTOs.
    class SilentEventSource { close() {} }
    // @ts-expect-error narrow test-only EventSource replacement
    window.EventSource = SilentEventSource
  })
  await page.context().addCookies([
    { name: 'companion-e2e-id', value: id, url: 'http://127.0.0.1:4173' },
    { name: 'companion-e2e-fail-resources', value: options.failResources ? '1' : '0', url: 'http://127.0.0.1:4173' },
    { name: 'companion-e2e-delay-detail', value: options.delayDetail ? '1' : '0', url: 'http://127.0.0.1:4173' },
    { name: 'companion-e2e-revoke-resources', value: options.revokeResources ? '1' : '0', url: 'http://127.0.0.1:4173' },
    { name: 'companion-e2e-unknown-eviction', value: options.unknownEviction ? '1' : '0', url: 'http://127.0.0.1:4173' },
    { name: 'companion-e2e-unknown-action', value: options.unknownAction ? '1' : '0', url: 'http://127.0.0.1:4173' },
  ])
  return { async stats(): Promise<Simulation> { return page.evaluate(async currentID => (await (await fetch(`/__companion-e2e__/stats?id=${encodeURIComponent(currentID)}`)).json()).data, id) } }
}

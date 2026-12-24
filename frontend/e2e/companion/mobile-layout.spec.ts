import { expect, test, type Locator, type Page } from '@playwright/test'
import { installCompanionSimulation } from './fixtures'

async function fitsScreen(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

async function touchTarget(control: Locator) {
  await expect(control).toBeInViewport()
  expect(await control.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
}

test('the HTTPS check gives the next desktop step without granting access or reporting a lost session', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.route('**/companion/api/v1/session', route => route.fulfill({
    status: 401, json: { error: { code: 'unauthenticated', message: 'No session', retryable: false } },
  }))
  await page.goto('/companion/')
  await expect(page.getByRole('status')).toContainText('Your phone can reach Kubikles.')
  await expect(page.getByText('Create invitation', { exact: true })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect((await simulation.stats()).resourceCalls).toBe(0)
  await page.unroute('**/companion/api/v1/session')
  await page.evaluate(() => { window.location.hash = 'pair=abcdefghijklmnop' })
  await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
  await expect(page).not.toHaveURL(/#pair=/)
  expect((await simulation.stats()).requests.filter(request => request.includes('/pair'))).toHaveLength(1)
})

test('narrow list recovery and resource kind search stay usable after a long scroll', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const simulation = await installCompanionSimulation(page)
  await page.goto('/companion/')
  await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
  const filter = page.getByLabel('Search resources by name')
  await filter.fill('absent-name')
  await expect(page.getByText('No names match this filter.')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filter' }).click()
  await expect(filter).toHaveValue('')
  await fitsScreen(page)
  await page.evaluate(() => window.scrollTo(0, 3500))
  const resources = page.getByRole('button', { name: 'Resources', exact: true })
  await touchTarget(resources)
  const start = (await simulation.stats()).resourceCalls
  await resources.click()
  const close = page.getByRole('button', { name: 'Close navigation' })
  await touchTarget(close)
  await touchTarget(page.getByLabel('Namespace', { exact: true }))
  await page.getByLabel('Find resource kind').fill('example.io')
  await expect(page.getByRole('button', { name: /Widgets/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Deployments/ })).toHaveCount(0)
  expect((await simulation.stats()).resourceCalls).toBe(start)
  await page.keyboard.press('Escape')
  await expect(resources).toBeFocused()
  await expect(page.getByRole('navigation')).toHaveCount(0)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(3000)
  await resources.click()
  await page.getByLabel('Find resource kind').fill('widget')
  await page.getByRole('button', { name: /Widgets/ }).click()
  await expect(page.getByRole('heading', { name: 'Widgets' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^widget/ })).toBeVisible()
  await expect(page.getByRole('navigation')).toHaveCount(0)
  await fitsScreen(page)
})

test('detail and rotated logs open at the top, preserve the selected history on retry and keep Back reachable', async ({ page }) => {
  await installCompanionSimulation(page)
  let previousRequests = 0
  await page.route('**/companion/api/v1/pods/logs?*', async route => {
    const params = new URL(route.request().url()).searchParams
    if (params.get('container') === 'init' && params.get('previous') === 'true' && ++previousRequests === 1) {
      await route.fulfill({ status: 503, json: { error: { code: 'cluster_unavailable', message: 'Try again', retryable: true } } })
      return
    }
    await route.continue()
  })
  await page.goto('/companion/')
  await page.getByRole('button', { name: 'pod-100-with-a-long-synthetic-name' }).click()
  const logs = page.getByRole('button', { name: 'Logs' })
  await touchTarget(logs)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  await logs.click()
  await expect(page.getByText('synthetic log marker')).toBeVisible()
  const container = page.getByLabel('Log container')
  await touchTarget(container)
  await container.selectOption('init')
  await page.getByLabel('Previous container').check()
  await page.getByRole('button', { name: 'Retry recent history' }).click()
  await expect(page.getByText('synthetic init log marker')).toBeVisible()
  expect(previousRequests).toBe(2)
  await expect(page.getByRole('button', { name: 'Start follow' })).toBeDisabled()
  await expect(page.getByLabel('Previous container')).toBeChecked()
  await expect(container).toHaveValue('init')
  await page.setViewportSize({ width: 740, height: 360 })
  await touchTarget(page.getByRole('button', { name: 'Back to pod details' }))
  await touchTarget(container)
  await expect(page.getByLabel('Log output')).toBeInViewport({ ratio: .99 })
  await fitsScreen(page)
  await page.getByRole('button', { name: 'Back to pod details' }).click()
  await expect(page.getByRole('heading', { name: 'pod-100-with-a-long-synthetic-name' })).toBeInViewport()
})

test('live logs follow the tail, let the reader scroll back and stop on request', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.goto('/companion/')
  await page.getByRole('button', { name: 'alpha-pod' }).click()
  await page.getByRole('button', { name: 'Logs' }).click()
  await page.getByRole('button', { name: 'Start follow' }).click()
  const stop = page.getByRole('button', { name: 'Stop follow' })
  const latest = page.getByRole('button', { name: 'Jump to latest' })
  await expect(stop).toBeVisible()
  await expect(page.getByLabel('Log output')).toContainText('Simulated line 70')
  await expect(latest).toBeDisabled()
  const output = page.getByLabel('Log output')
  await output.evaluate(element => { element.scrollTop = 0 })
  await expect(latest).toBeEnabled()
  const count = await output.locator('span').count()
  await expect.poll(() => output.locator('span').count()).toBeGreaterThan(count)
  expect(await output.evaluate(element => element.scrollTop)).toBe(0)
  await latest.click()
  await expect(latest).toBeDisabled()
  await stop.click()
  await expect(page.getByText('Live follow stopped.')).toBeVisible()
  await expect(output).toContainText('Simulated line 70')
  expect((await simulation.stats()).requests.filter(request => request.includes('follow=true'))).toHaveLength(1)
})

test('polling preserves the list position and a pod confirmation, and cancel leaves a usable action', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.clock.install({ time: new Date('2026-12-20T10:00:00Z') })
  await page.goto('/companion/')
  await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
  const previous = (await simulation.stats()).resourceCalls
  await page.evaluate(() => window.scrollTo(0, 4200))
  const refreshDone = page.waitForResponse(response => response.url().includes('/api/v1/resources?'))
  await page.clock.fastForward(16_000)
  await refreshDone
  await expect.poll(async () => (await simulation.stats()).resourceCalls).toBeGreaterThan(previous)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(4000)
  await page.getByRole('button', { name: 'alpha-pod' }).click()
  const kill = page.getByRole('button', { name: 'Kill', exact: true })
  await kill.click()
  await expect(page.getByRole('region', { name: 'Kill confirmation' })).toBeVisible()
  await page.clock.fastForward(11_000)
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(kill).toBeVisible()
  expect((await simulation.stats()).posts).toBe(0)
})

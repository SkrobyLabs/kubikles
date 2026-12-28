import { expect, test, type Locator, type Page } from '@playwright/test'
import { installCompanionSimulation } from './fixtures'

async function fitsScreen(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

async function touchTarget(control: Locator) {
  await expect(control).toBeInViewport()
  expect(await control.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
}

test('the home screen launches a clean Companion URL with real Kubikles icons', async ({ page }) => {
  await installCompanionSimulation(page)
  await page.goto('/companion/?context=private#pair=abcdefghijklmnop')
  const manifestURL = await page.locator('link[rel="manifest"]').evaluate((node: HTMLLinkElement) => node.href)
  const response = await page.request.get(manifestURL)
  expect(response.headers()['content-type']).toContain('application/manifest+json')
  const manifest = await response.json()
  expect(manifest).toMatchObject({
    name: 'Kubikles Companion', short_name: 'Kubikles', display: 'standalone',
    id: '/companion/', start_url: '/companion/', scope: '/companion/',
  })
  const icons = manifest.icons as { src: string; sizes: string; purpose?: string }[]
  expect(icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ sizes: '192x192' }),
    expect.objectContaining({ sizes: '512x512' }),
    expect.objectContaining({ purpose: 'maskable' }),
  ]))
  const touch = await page.locator('link[rel="apple-touch-icon"]').evaluate((node: HTMLLinkElement) => node.href)
  for (const { src, sizes } of [...icons, { src: touch, sizes: '180x180' }]) {
    const url = new URL(src, manifestURL)
    expect(url.origin).toBe(new URL(page.url()).origin)
    const size = await page.evaluate(async href => {
      const image = new Image()
      image.src = href
      await image.decode()
      return image.naturalWidth + 'x' + image.naturalHeight
    }, url.href)
    expect(size).toBe(sizes)
  }
})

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
  await page.getByRole('button', { name: 'Confirm and continue' }).click()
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
  await page.locator('.companion-resource-list li').first().waitFor()
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2 - innerHeight / 2))
  await page.getByRole('button', { name: 'pod-100-with-a-long-synthetic-name' }).click()
  const logs = page.getByRole('button', { name: 'Logs', exact: true })
  await touchTarget(logs)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  await logs.click()
  await expect(page.getByText('synthetic log marker')).toBeVisible()
  const container = page.getByLabel('Log container')
  await touchTarget(container)
  await container.selectOption('init')
  await page.getByRole('button', { name: 'Options' }).click()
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

test('pod logs display ANSI colors in history and live follow without interpreting markup', async ({ page }) => {
  await installCompanionSimulation(page)
  await page.route('**/companion/api/v1/pods/logs?*', async route => {
    const params = new URL(route.request().url()).searchParams
    if (params.get('follow') === 'true') {
      const line = { text: '\x1b[38;2;12;210;145mlive\x1b[0m tail', truncated: true }
      await route.fulfill({ contentType: 'text/event-stream', body: 'event: log\ndata: ' + JSON.stringify(line) + '\n\n' })
      return
    }
    const text = params.get('previous') === 'true' ? '\x1b[38;5;0196mprevious\x1b[m' : '\x1b[1;31merror\x1b[0m <b>literal</b>\nplain'
    await route.fulfill({ json: { data: { text, truncated: false } } })
  })
  await page.goto('/companion/')
  await page.getByRole('button', { name: 'alpha-pod' }).click()
  await page.getByRole('button', { name: 'Logs', exact: true }).click()
  const output = page.getByLabel('Log output')
  await expect(output).toHaveText('error <b>literal</b>\nplain')
  await expect(output.locator('b')).toHaveCount(0)
  const error = output.getByText('error', { exact: true })
  await expect(error).toHaveCSS('font-weight', '700')
  await expect(error).not.toHaveCSS('color', await output.evaluate(node => getComputedStyle(node).color))
  await page.getByRole('button', { name: 'Options' }).click()
  await page.getByLabel('Previous container').check()
  await expect(output.getByText('previous', { exact: true })).toHaveCSS('color', 'rgb(255, 0, 0)')
  await page.getByLabel('Previous container').uncheck()
  await page.getByRole('button', { name: 'Start follow' }).click()
  await expect(output).toHaveText('live tail [log limit reached]')
  await expect(output.getByText('live', { exact: true })).toHaveCSS('color', 'rgb(12, 210, 145)')
  await fitsScreen(page)
})

test('a tap expands and collapses real text in bounded history and fragmented live logs', async ({ page }) => {
  await installCompanionSimulation(page)
  let requests = 0
  await page.route('**/companion/api/v1/pods/logs?*', async route => {
    requests++
    const long = 'k'.repeat(64 * 1024 - 3) + '\x1b[3'
    const tail = '2mvisible end\x1b[0m'
    if (new URL(route.request().url()).searchParams.get('follow') === 'true') {
      const frame = (text: string, more: boolean) => 'event: log\ndata: ' + JSON.stringify({ text, more, truncated: false }) + '\n\n'
      await route.fulfill({ contentType: 'text/event-stream', body: frame(long, true) + frame(tail, false) })
    } else {
      const text = 'ordinary\n'.repeat(199) + long + tail
      await route.fulfill({ json: { data: { text, truncated: true } } })
    }
  })
  await page.goto('/companion/')
  await page.getByRole('button', { name: 'alpha-pod' }).click()
  await page.getByRole('button', { name: 'Logs', exact: true }).click()
  const output = page.getByLabel('Log output')
  for (const live of [false, true]) {
    if (live) await page.getByRole('button', { name: 'Start follow' }).click()
    await expect(output.locator('[data-log-id]')).toHaveCount(live ? 1 : 200)
    const more = output.getByRole('button', { name: '[line truncated]' })
    await expect(more).toHaveCount(1)
    await touchTarget(more)
    await expect(output).not.toContainText('visible end')
    await more.tap()
    await expect(output.getByText('visible end', { exact: true })).toHaveCSS('color', 'rgb(112, 217, 143)')
    await expect(output.getByRole('button', { name: '[collapse line]' })).not.toBeInViewport()
    await output.getByRole('button', { name: '[collapse line]' }).tap()
    await expect(output).not.toContainText('visible end')
    await expect(more).toBeVisible()
    await fitsScreen(page)
  }
  expect(requests).toBe(2)
})

test('live logs follow the tail, let the reader scroll back and stop on request', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.goto('/companion/')
  await page.getByRole('button', { name: 'alpha-pod' }).click()
  await page.getByRole('button', { name: 'Logs', exact: true }).click()
  await page.getByRole('button', { name: 'Start follow' }).click()
  const stop = page.getByRole('button', { name: 'Stop follow' })
  const latest = page.getByRole('button', { name: 'Jump to latest' })
  await expect(stop).toBeVisible()
  await expect(page.getByLabel('Log output')).toContainText('Simulated line 70')
  const output = page.getByLabel('Log output')
  const atBottom = () => output.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop <= 4)
  await expect(latest).toBeHidden()
  await expect.poll(atBottom).toBe(true)
  await output.evaluate(element => { element.scrollTop = 0 })
  await expect(latest).toBeEnabled()
  const count = await output.locator('[data-log-id]').count()
  await expect.poll(() => output.locator('[data-log-id]').count()).toBeGreaterThan(count)
  expect(await output.evaluate(element => element.scrollTop)).toBe(0)
  await latest.click()
  await expect(latest).toBeHidden()
  await expect.poll(atBottom).toBe(true)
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
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.getByRole('button', { name: 'alpha-pod' }).click()
  const kill = page.getByRole('button', { name: 'Kill', exact: true })
  await kill.click()
  const review = page.getByRole('region', { name: 'Kill confirmation' })
  await expect(review).toBeFocused()
  await expect(review.getByRole('heading')).toBeInViewport({ ratio: 1 })
  await page.clock.fastForward(11_000)
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(kill).toBeFocused()
  expect((await simulation.stats()).posts).toBe(0)
})

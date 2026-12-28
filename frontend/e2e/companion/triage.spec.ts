import { expect, test } from '@playwright/test'
import { installCompanionSimulation } from './fixtures'

const kind = { group: '', version: 'v1', resource: 'pods', kind: 'Pod', label: 'Pods', namespaced: true }

function pod(index: number) {
  const name = index === 1999 ? 'worker-not-ready' : 'worker-' + String(index).padStart(4, '0') + (index % 4 ? '' : '-long-name'.repeat(6))
  return {
    identity: { context: 'ctx-a', group: '', version: 'v1', resource: 'pods', namespace: 'acceptance', name, uid: 'uid-' + name, resourceVersion: '1' },
    kind, createdAt: '2026-09-16T00:00:00Z', status: index === 4 ? 'Succeeded' : index === 7 ? 'Failed' : 'Running',
    ready: { ready: [4, 7, 1999].includes(index) ? 0 : 1, total: 1 }, restarts: index === 5 ? 30 : 0,
  }
}

test('pods render before discovery, window 2,000 rows and retain a late match through Back', async ({ page }) => {
  await installCompanionSimulation(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/companion/api/v1/{kinds,namespaces}?*', async route => { await pending; await route.continue() })
  let pages = 0
  await page.route('**/companion/api/v1/resources?*', async route => {
    pages++
    const start = Number(new URL(route.request().url()).searchParams.get('continue') || 0)
    await route.fulfill({ json: { data: {
      items: Array.from({ length: 200 }, (_, i) => pod(start + i)), continue: start < 1800 ? String(start + 200) : undefined,
    } } })
  })
  await page.goto('/companion/')
  const list = page.locator('.companion-resource-list')
  const rows = list.getByRole('listitem')
  const all = page.getByRole('button', { name: 'All 2000', exact: true })
  try {
    await expect(rows.first()).toContainText('worker-0000')
    await expect(all).toBeVisible()
    expect(pages).toBe(10)
  } finally { release() }
  expect(await rows.count()).toBeLessThan(50)
  await expect(rows.first()).toHaveAttribute('aria-setsize', '2000')
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect(rows.last()).toHaveAttribute('aria-posinset', '2000')
  await expect(list.getByText('worker-not-ready')).toBeInViewport()
  const navTop = await page.getByRole('group', { name: 'Companion navigation' }).evaluate(el => el.getBoundingClientRect().top)
  await expect.poll(() => rows.last().evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(navTop)
  await page.evaluate(() => window.scrollBy(0, -900))
  await expect(list.getByText('worker-not-ready')).not.toBeInViewport()
  await page.getByRole('button', { name: 'Pods', exact: true }).click()
  const issues = page.getByRole('button', { name: 'Problems 2', exact: true })
  await issues.click()
  await expect(rows).toHaveCount(2)
  const filter = page.getByLabel('Search resources by name')
  await filter.fill('NOT-READY')
  await expect(rows).toHaveCount(1)
  expect(pages).toBe(10)
  await rows.first().getByRole('button').click()
  await expect(page.getByLabel('Pod details')).toBeVisible()
  await page.goBack()
  await expect(filter).toHaveValue('NOT-READY')
  await expect(page.getByRole('button', { name: 'Problems 1', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('worker-not-ready')
  await filter.fill('')
  await all.click()
  await expect(rows.first()).toHaveAttribute('aria-posinset', '1')
  expect(await rows.count()).toBeLessThan(50)
})

test('Back anchors the tapped pod even when neighboring names wrap differently', async ({ page }) => {
  await installCompanionSimulation(page)
  await page.route('**/companion/api/v1/resources?*', route => route.fulfill({ json: { data: {
    items: Array.from({ length: 200 }, (_, i) => pod(i)),
  } } }))
  await page.goto('/companion/')
  await expect(page.getByRole('button', { name: 'All 200', exact: true })).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2 - innerHeight / 2))
  const target = page.getByRole('button', { name: 'worker-0101' })
  await target.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const position = () => target.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return el.getBoundingClientRect().top
  })
  const top = await position()
  await target.click()
  await expect(page.getByLabel('Pod details')).toBeVisible()
  await page.goBack()
  await expect(target).toBeInViewport()
  await expect.poll(async () => Math.abs(await position() - top)).toBeLessThan(3)
  await target.click()
  await expect(page.getByLabel('Pod details')).toBeVisible()
  await page.setViewportSize({ width: 740, height: 360 })
  await page.goBack()
  await expect(target).toBeInViewport({ ratio: 1 })
  const nav = page.getByRole('group', { name: 'Companion navigation' })
  const bottom = await nav.evaluate(el => el.getBoundingClientRect().top)
  expect(await target.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(bottom)
})

test('Back allows searching the same list while a network refresh is still pending', async ({ page }) => {
  await installCompanionSimulation(page)
  await page.goto('/companion/')
  const alpha = page.getByRole('button', { name: 'alpha-pod' })
  await alpha.click()
  await expect(page.getByLabel('Pod details')).toBeVisible()
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/companion/api/v1/resources?*', async route => { await pending; await route.continue() })
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true })
  const filter = page.getByLabel('Search resources by name')
  try {
    await page.goBack()
    await expect(alpha).toBeInViewport()
    await expect(refresh).toBeDisabled()
    await filter.fill('sparse')
    await expect(alpha).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'sparse-pod' })).toBeVisible()
  } finally { release() }
  await expect(refresh).toBeEnabled()
  await expect(filter).toHaveValue('sparse')
  await expect(page.locator('.companion-resource-row')).toHaveCount(1)
})

test('Back dismisses one navigation sheet and restores the list after a deliberate kind change', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.goto('/companion/')
  const filter = page.getByLabel('Search resources by name')
  const context = page.getByRole('button', { name: 'Context', exact: true })
  const resources = page.getByRole('button', { name: 'Resources', exact: true })
  await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
  await filter.fill('alpha')
  const before = (await simulation.stats()).resourceCalls
  await resources.click()
  await context.click()
  await page.getByLabel('Kubernetes context').selectOption('team/dev')
  await page.goBack()
  await expect(context).toBeFocused()
  await expect(page.getByRole('navigation')).toHaveCount(0)
  await expect(page.locator('.companion-location')).toContainText('ctx-a')
  await expect(filter).toHaveValue('alpha')
  expect((await simulation.stats()).resourceCalls).toBe(before)
  await page.goForward()
  await expect(page.getByLabel('Kubernetes context')).toHaveValue('ctx-a')
  await resources.click()
  await page.getByLabel('Find resource kind').fill('deployment')
  await page.getByRole('button', { name: /Deployments/ }).click()
  await expect(page.getByRole('heading', { name: 'Deployments' })).toBeVisible()
  await page.goBack()
  await expect(filter).toHaveValue('alpha')
  await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
  await expect(page.getByRole('navigation')).toHaveCount(0)
  await page.goForward()
  await expect(page.getByRole('heading', { name: 'Deployments' })).toBeVisible()
})

test('explicit refresh renews an expired preview without closing the selected container', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  let previews = 0
  await page.route('**/companion/api/v1/pods/eviction-preview?*', async route => {
    const response = await route.fetch()
    const body = await response.json()
    if (++previews === 1) body.data.expiresAt = '2000-01-01T00:00:00Z'
    await route.fulfill({ response, json: body })
  })
  await page.goto('/companion/')
  await page.getByRole('button', { name: 'alpha-pod' }).click()
  await expect(page.getByText('This confirmation has expired.', { exact: false })).toBeVisible()
  await page.getByText('app', { exact: true }).click()
  await expect(page.getByRole('button', { name: 'Logs for app' })).toBeVisible()
  await page.getByRole('button', { name: 'Refresh details' }).click()
  await expect(page.getByRole('button', { name: 'Kill', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Logs for app' })).toBeVisible()
  expect(previews).toBe(2)
  expect((await simulation.stats()).posts).toBe(0)
})

test('a broad custom type search mounts only nearby choices and supports a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await installCompanionSimulation(page)
  const custom = Array.from({ length: 1000 }, (_, i) => ({
    ...kind, group: 'vendor.example.io', resource: 'widgets' + i, kind: 'Widget' + i, label: 'Widgets ' + i,
  }))
  await page.route('**/companion/api/v1/kinds?*', route => route.fulfill({ json: { data: { kinds: [kind, ...custom] } } }))
  await page.goto('/companion/')
  await page.getByRole('button', { name: 'Resources', exact: true }).click()
  const menu = page.getByRole('navigation')
  const search = menu.getByLabel('Find resource kind')
  await search.fill('vendor.example.io')
  await expect(menu.getByRole('listitem').first()).toHaveAttribute('aria-setsize', '1000')
  expect(await menu.getByRole('listitem').count()).toBeLessThan(40)
  await menu.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(menu.getByRole('listitem').last()).toHaveAttribute('aria-posinset', '1000')
  expect(await menu.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await search.fill('widgets999')
  await expect(menu.getByRole('listitem')).toHaveCount(1)
  await expect(menu.getByRole('button', { name: /Widgets 999/ })).toBeVisible()
})

test('verified detail shows before optional events and only expands JSON as escaped text on demand', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/companion/api/v1/resource-events?*', async route => { await pending; await route.continue() })
  await page.route('**/companion/api/v1/resource?*', async route => {
    const response = await route.fetch()
    const body = await response.json()
    body.data.spec.note = '<script>unsafe</script>'
    await route.fulfill({ response, json: body })
  })
  await page.goto('/companion/?view=detail&context=ctx-a&group=apps&version=v1&resource=deployments&namespace=acceptance&name=web&uid=uid-web')
  try {
    await expect(page.getByLabel('Live health')).toContainText('2/2 ready')
    await expect(page.locator('.companion-details pre')).toHaveCount(0)
    await page.getByText('Specification', { exact: true }).click()
    await expect(page.locator('.companion-details pre')).toContainText('<script>unsafe</script>')
    await expect(page.locator('.companion-details script')).toHaveCount(0)
    await page.getByText('Specification', { exact: true }).click()
    await expect(page.locator('.companion-details pre')).toHaveCount(0)
    expect((await simulation.stats()).resourceCalls).toBe(0)
  } finally { release() }
  await expect(page.getByLabel('Live health')).toContainText('SyntheticWarning')
})

test('selecting container logs makes one request and a trimmed burst preserves the line being read', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.addInitScript(() => {
    const nativeFetch = window.fetch
    window.fetch = async (input, init) => {
      if (!String(input).includes('follow=true')) return nativeFetch(input, init)
      const stream = new ReadableStream({
        start(controller) {
          let id = 0
          const emit = (count: number) => {
            const chunk = Array.from({ length: count }, () =>
              'event: log\ndata: ' + JSON.stringify({ text: 'Reading line ' + ++id, truncated: false }) + '\n\n').join('')
            controller.enqueue(new TextEncoder().encode(chunk))
          }
          emit(1950)
          window.addEventListener('send-log-burst', () => emit(150), { once: true })
        },
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    }
  })
  await page.goto('/companion/')
  await page.getByRole('button', { name: 'alpha-pod' }).click()
  await page.getByText('init', { exact: true }).click()
  await page.getByRole('button', { name: 'Logs for init', exact: true }).click()
  const output = page.getByLabel('Log output')
  await expect(output).toContainText('synthetic init log marker')
  expect((await simulation.stats()).requests.filter(request => request.includes('/pods/logs?'))).toHaveLength(1)
  await page.getByRole('button', { name: 'Start follow' }).click()
  await expect(output.locator('[data-log-id]')).toHaveCount(1950)
  const line = output.getByText('Reading line 780', { exact: true })
  await line.evaluate(element => element.scrollIntoView({ block: 'center' }))
  const jump = page.getByRole('button', { name: 'Jump to latest' })
  await expect(jump).toBeEnabled()
  const top = await line.evaluate(element => element.getBoundingClientRect().top)
  await page.evaluate(() => window.dispatchEvent(new Event('send-log-burst')))
  await expect(output.locator('[data-log-id]')).toHaveCount(2000)
  await expect(page.getByText('100 older lines removed.')).toBeVisible()
  await expect(jump).toContainText('150 new')
  await expect(jump).toHaveAccessibleDescription('150 new')
  await expect(page.locator('.phone-log-source')).toHaveText('Live')
  await expect(page.getByText('Scroll paused')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('phone-tail.png'), scale: 'css' })
  expect(Math.abs(await line.evaluate(element => element.getBoundingClientRect().top) - top)).toBeLessThan(2)
  await jump.click()
  await expect(output.getByText('Reading line 2100', { exact: true })).toBeInViewport()
})

test('thumb filters and clearing search restore the same visible resource or a bounded fallback', async ({ page }) => {
  await installCompanionSimulation(page)
  let items = Array.from({ length: 480 }, (_, i) => pod(i))
  await page.route('**/companion/api/v1/resources?*', route => route.fulfill({ json: { data: { items } } }))
  await page.goto('/companion/')
  const all = page.getByRole('button', { name: /^All \d+$/ })
  const issues = page.getByRole('button', { name: /^Problems 1$/ })
  await expect(all).toHaveText('All 480')
  await expect(page.locator('.phone-freshness')).toContainText('Updated')
  await page.evaluate(() => window.scrollTo(0, 8250))
  const anchor = () => page.evaluate(() => {
    const top = document.querySelector('.companion-toolbar')!.getBoundingClientRect().bottom
    const el = Array.from(document.querySelectorAll<HTMLElement>('[data-row-key]')).find(row => row.getBoundingClientRect().top >= top)
    return el && { uid: el.dataset.rowKey!, top: Math.round(el.getBoundingClientRect().top) }
  })
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(7000)
  await expect.poll(() => page.locator('[data-row-key]').first().getAttribute('aria-posinset')).not.toBe('1')
  // Allow initial ResizeObserver corrections for wrapped names to settle
  // before recording the first fully visible row.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const before = (await anchor())!
  const position = (await issues.boundingBox())!
  expect(position.y).toBeGreaterThan(500)
  await issues.tap()
  await expect(page.locator('.companion-resource-row')).toHaveCount(1)
  await all.tap()
  await expect.poll(async () => (await anchor())?.uid).toBe(before.uid)
  expect(Math.abs((await anchor())!.top - before.top)).toBeLessThan(3)
  const search = page.getByLabel('Search resources by name')
  await search.fill('worker-0007')
  await expect(page.locator('.companion-resource-row')).toHaveCount(1)
  await search.fill('')
  await expect.poll(async () => (await anchor())?.uid).toBe(before.uid)
  expect(Math.abs((await anchor())!.top - before.top)).toBeLessThan(3)
  await page.screenshot({ path: test.info().outputPath('phone-list.png') })
  await issues.tap()
  items = items.filter(item => item.identity.uid !== before.uid)
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(all).toHaveText('All 479')
  await all.tap()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(7000)
  await expect.poll(async () => (await anchor())?.uid).not.toBe(before.uid)
})

test('context review verifies only the requested pod access and remembers a restricted namespace', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  const checks: string[][] = []
  await page.route('**/companion/api/v1/namespaces?*', route => {
    if (new URL(route.request().url()).searchParams.get('context') !== 'team/dev') return route.continue()
    return route.fulfill({ status: 403, json: { error: { code: 'cluster_forbidden' } } })
  })
  await page.route('**/companion/api/v1/scope-access?*', route => {
    const query = new URL(route.request().url()).searchParams
    const context = query.get('context')!
    checks.push([context, query.get('namespace')!])
    return route.fulfill({ json: { data: { pods: 'allowed', logs: context === 'ctx-a' ? 'allowed' : 'denied', eviction: 'unknown' } } })
  })
  await page.goto('/companion/')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const cluster = page.getByLabel('Kubernetes context')
  await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
  const before = (await simulation.stats()).resourceCalls
  await button('Context').tap()
  await expect(button('Apply namespace')).toBeDisabled()
  await cluster.selectOption('team/dev')
  const manual = page.getByLabel('Enter namespace')
  await manual.fill('Invalid name')
  await expect(button('Use team/dev')).toBeDisabled()
  await expect(button('Compare pod access')).toHaveCount(0)
  await manual.fill('private-ns')
  expect(checks).toEqual([])
  await button('Compare pod access').tap()
  const permissions = page.getByRole('table', { name: 'Kubernetes pod permissions' })
  await expect(permissions).toBeVisible()
  await expect(permissions.getByRole('row', { name: 'Read logs Allowed Denied' })).toBeVisible()
  await expect(permissions.getByRole('row', { name: 'Evict pods Unknown Unknown' })).toBeVisible()
  expect(checks.sort()).toEqual([['ctx-a', ''], ['team/dev', 'private-ns']])
  await expect(button('Use team/dev')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: test.info().outputPath('phone-scope.png'), scale: 'css' })
  await manual.fill('another')
  await expect(permissions).toHaveCount(0)
  await manual.fill('private-ns')
  expect((await simulation.stats()).resourceCalls).toBe(before)
  await button('Use team/dev').tap()
  await expect(page.locator('.companion-location')).toContainText('team/dev · private-ns')
  await button('Context').tap()
  await cluster.selectOption('ctx-a')
  await expect(page.getByLabel('Namespace', { exact: true })).toHaveValue('')
  await button('Use ctx-a').tap()
  await button('Context').tap()
  await cluster.selectOption('team/dev')
  await expect(manual).toHaveValue('private-ns')
  await button('Context').tap()
  await expect(page.locator('.companion-location')).toContainText('ctx-a')
  expect((await simulation.stats()).posts).toBe(0)
})

test('resource picker confirms scope, distinguishes unknown counts and shows the active kind during search', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.goto('/companion/')
  await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
  const before = (await simulation.stats()).resourceCalls
  const menu = page.getByRole('navigation')
  const open = page.getByRole('button', { name: 'Resources', exact: true })
  await open.tap()
  await expect(menu.locator('.companion-kinds button[aria-pressed="true"] .phone-kind-count')).toHaveText('201')
  await expect(menu.getByRole('button', { name: 'Deployments', exact: true }).locator('.phone-kind-count')).toHaveAttribute('data-unknown', 'true')
  await page.screenshot({ path: test.info().outputPath('phone-kinds.png'), scale: 'css' })
  const search = menu.getByLabel('Find resource kind')
  await search.fill('apps/v1/deployments')
  await expect(menu.locator('.companion-current')).toContainText('Pods')
  await expect(menu.getByRole('listitem')).toHaveCount(1)
  await menu.getByLabel('Namespace', { exact: true }).selectOption('acceptance')
  await expect(search).not.toBeVisible()
  await menu.getByRole('button', { name: 'Keep current namespace' }).tap()
  await expect(search).toHaveValue('apps/v1/deployments')
  expect((await simulation.stats()).resourceCalls).toBe(before)
  await menu.getByLabel('Namespace', { exact: true }).selectOption('acceptance')
  await menu.getByRole('button', { name: 'Apply namespace' }).tap()
  await expect(menu).toHaveCount(0)
  await expect(page.locator('.companion-location')).toContainText('ctx-a · acceptance')
  await expect.poll(async () => (await simulation.stats()).requests.some(url => url.includes('/resources?') && url.includes('namespace=acceptance'))).toBe(true)
})

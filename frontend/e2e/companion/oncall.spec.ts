import { expect, test } from '@playwright/test'
import { installCompanionSimulation } from './fixtures'

const workloadRoute = '/companion/?view=detail&context=ctx-a&group=apps&version=v1&resource=deployments&namespace=acceptance&name=web&uid=uid-web'
const widgetRoute = '/companion/?view=detail&context=ctx-a&group=example.io&version=v1&resource=widgets&namespace=acceptance&name=widget&uid=uid-widget'

test('confirms one bounded workload action and checks its retained result at 360px', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.goto(workloadRoute)
  await expect(page.getByRole('heading', { name: 'web' })).toBeVisible()
  await expect(page.getByLabel('Live health')).toContainText('2/2 ready')
  await page.getByLabel('Requested replicas').fill('0')
  await page.getByRole('button', { name: 'Preview Scale' }).click()
  await expect(page.getByRole('region', { name: 'Scale confirmation' })).toContainText('Scaling to zero')
  await page.screenshot({ path: test.info().outputPath('frontend-workload-confirmation.png'), fullPage: true })
  await page.getByRole('button', { name: 'Confirm Scale' }).click()
  const recent = page.getByRole('region', { name: 'Recent action result' })
  await expect(recent).toContainText('accepted')
  await expect(recent).toBeFocused()
  const nextAction = page.getByText('New action', { exact: true })
  await expect(nextAction).toBeVisible()
  await expect(page.getByLabel('Requested replicas')).toBeHidden()
  await nextAction.click()
  await expect(page.getByLabel('Requested replicas')).toBeVisible()
  await nextAction.click()
  await expect(page.getByLabel('Live health')).toContainText('Recovery pending/unknown')
  await page.getByRole('button', { name: 'Check outcome' }).click()
  await expect(page.getByRole('region', { name: 'Recent action result' })).toContainText('remains accepted')
  await page.screenshot({ path: test.info().outputPath('frontend-workload-result.png'), fullPage: true })
  expect((await simulation.stats()).posts).toBe(1)
})

test('reveals a review above the fold and restores keyboard focus on cancel', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.goto(workloadRoute)
  const replicas = page.getByLabel('Requested replicas')
  await replicas.fill('0')
  const preview = page.getByRole('button', { name: 'Preview Scale' })
  await preview.focus()
  await page.keyboard.press('Enter')
  const review = page.getByRole('region', { name: 'Scale confirmation' })
  await expect(review).toBeFocused()
  await expect.poll(() => review.evaluate(element => {
    const title = element.querySelector('h2')!.getBoundingClientRect()
    return title.top >= document.querySelector('header')!.getBoundingClientRect().bottom && title.bottom <= innerHeight
  })).toBe(true)
  await page.keyboard.press('Enter')
  await expect(review).toBeFocused()
  // WebKit's native Tab preference may skip buttons. Verify activation
  // independently of the host keyboard navigation setting.
  await page.getByRole('button', { name: 'Cancel' }).press('Enter')
  await expect(preview).toBeFocused()
  await expect(replicas).toHaveValue('0')
  expect((await simulation.stats()).posts).toBe(0)
})

test('keeps a previous outcome available if the action catalog fails to refresh', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.goto(workloadRoute)
  await page.getByLabel('Requested replicas').fill('0')
  await page.getByRole('button', { name: 'Preview Scale' }).click()
  await expect(page.getByRole('region', { name: 'Scale confirmation' })).toBeFocused()
  await page.context().addCookies([{ name: 'companion-e2e-catalog-error', value: '1', url: 'http://127.0.0.1:4173' }])
  await page.getByRole('button', { name: 'Confirm Scale' }).click()
  await expect(page.getByText('Action list unavailable.')).toBeVisible()
  const recent = page.getByRole('region', { name: 'Recent action result' })
  await expect(recent).toContainText('accepted')
  await recent.getByRole('button', { name: 'Check outcome' }).click()
  await expect(recent).toContainText('remains accepted')
  expect((await simulation.stats()).posts).toBe(1)
})

test('keeps an accepted result through same-session suspension and Back navigation', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.goto(workloadRoute)
  await page.evaluate(() => {
    const detail = { view: 'detail', context: 'ctx-a', group: 'apps', version: 'v1', resource: 'deployments', namespace: 'acceptance', name: 'web', uid: 'uid-web' }
    const list = { view: 'list', context: 'ctx-a', group: 'apps', version: 'v1', resource: 'deployments', namespace: 'acceptance' }
    window.history.replaceState({ route: list, list: { search: '', scroll: 0 } }, '', '/companion/?view=list&context=ctx-a&group=apps&version=v1&resource=deployments&namespace=acceptance')
    window.history.pushState({ route: detail }, '', '/companion/?view=detail&context=ctx-a&group=apps&version=v1&resource=deployments&namespace=acceptance&name=web&uid=uid-web')
  })
  await page.getByLabel('Requested replicas').fill('0')
  await page.getByRole('button', { name: 'Preview Scale' }).click()
  await page.getByRole('button', { name: 'Confirm Scale' }).click()
  await expect(page.getByRole('region', { name: 'Recent action result' })).toBeVisible()
  await page.evaluate(() => {
    let visibility = 'hidden'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
    window.dispatchEvent(new Event('pageshow'))
    document.dispatchEvent(new Event('visibilitychange'))
    visibility = 'visible'
    window.dispatchEvent(new Event('pageshow'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.getByRole('region', { name: 'Recent action result' })).toContainText('accepted')
  await page.getByRole('button', { name: 'Back to resource list' }).click()
  await expect(page).toHaveURL(/view=list/)
  await page.goForward()
  await expect(page.getByRole('region', { name: 'Recent action result' })).toContainText('accepted')
  expect((await simulation.stats()).posts).toBe(1)
})

test('checks an uncertain action through GET only without replaying its POST', async ({ page }) => {
  const simulation = await installCompanionSimulation(page, { unknownAction: true })
  await page.goto(workloadRoute)
  await page.getByLabel('Requested replicas').fill('0')
  await page.getByRole('button', { name: 'Preview Scale' }).click()
  await page.getByRole('button', { name: 'Confirm Scale' }).click()
  await expect(page.getByRole('region', { name: 'Recent action result' })).toContainText('Outcome unknown')
  await expect(page.getByText('New action', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Refresh details' }).click()
  await expect(page.getByRole('region', { name: 'Recent action result' })).toContainText('Outcome unknown')
  await expect(page.getByText('New action', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Check outcome' }).click()
  await expect(page.getByRole('region', { name: 'Recent action result' })).toContainText('in progress')
  await expect(page.getByText('New action', { exact: true })).toHaveCount(0)
  const stats = await simulation.stats()
  expect(stats.posts).toBe(1)
  expect(stats.requests.filter(request => request.startsWith('GET /companion/api/v1/resource-actions/result'))).toHaveLength(1)
})

test('requires exactly one selected CRD target before its single execution', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.goto(widgetRoute)
  await page.getByRole('button', { name: 'Preview Restart Widget' }).click()
  const choices = page.getByRole('region', { name: 'Choose one action target' })
  await expect(choices).toBeFocused()
  await expect(choices).toContainText('never runs a bulk action')
  await page.getByRole('button', { name: 'Widget: widget-target' }).click()
  await expect(page.getByRole('region', { name: 'Restart Widget confirmation' })).toContainText('uid-widget-target')
  await page.getByRole('button', { name: 'Confirm Restart Widget' }).click()
  await expect(page.getByRole('region', { name: 'Recent action result' })).toContainText('accepted')
  expect((await simulation.stats()).posts).toBe(1)
})

test('a failed result lookup keeps the recorded decision and earlier actions retain their own changes', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.goto(workloadRoute)
  const result = page.getByRole('region', { name: 'Recent action result' })
  const scale = async (value: string) => {
    await page.getByLabel('Requested replicas').fill(value)
    await page.getByRole('button', { name: 'Preview Scale' }).tap()
    await page.getByRole('button', { name: 'Confirm Scale' }).tap()
    await expect(result).toContainText('Replicas 2 → ' + value)
  }
  await scale('3')
  await page.route('**/companion/api/v1/resource-actions/result?*', route => route.abort('failed'))
  await result.getByRole('button', { name: 'Check outcome' }).tap()
  await expect(result).toContainText('last recorded outcome')
  await expect(result).toContainText('Accepted')
  await page.getByText('New action', { exact: true }).tap()
  await scale('4')
  await result.getByText('Earlier actions (1)').tap()
  await expect(result.locator('.phone-action-history')).toContainText('Replicas 2 → 3')
  await expect(result.locator('.phone-action-result')).toHaveCount(2)
  expect((await simulation.stats()).posts).toBe(2)
})

test('the phone filters large provider choices by UID and refuses to review another target', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.route('**/companion/api/v1/resource-actions/preview', async route => {
    const response = await route.fetch()
    const body = await response.json()
    if (body.data.requiresSelection) {
      const original = body.data.targets[0]
      body.data.targets = Array.from({ length: 18 }, (_, index) => ({
        ...original, identity: { ...original.identity, uid: 'target-' + index, namespace: 'team-' + index },
      }))
    }
    await route.fulfill({ response, json: body })
  })
  await page.goto(widgetRoute)
  await page.getByRole('button', { name: 'Preview Restart Widget' }).tap()
  await page.getByLabel('Find action target').fill('target-12')
  const row = page.getByRole('button', { name: /Widget: widget-target/ })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('team-12')
  await expect(row).toContainText('UID target-12')
  await page.screenshot({ path: test.info().outputPath('phone-target.png'), scale: 'css' })
  await row.tap()
  await expect(page.getByText(/target or proposed change no longer matches/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Confirm Restart Widget' })).toHaveCount(0)
  expect((await simulation.stats()).posts).toBe(0)
})

test('elapsed confirmations disable dispatch while preserving the requested count on cancel', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.clock.install({ time: new Date('2026-12-20T10:00:00Z') })
  await page.route('**/companion/api/v1/resource-actions/preview', async route => {
    const response = await route.fetch()
    const body = await response.json()
    body.data.expiresAt = '2026-12-20T10:01:00Z'
    await route.fulfill({ response, json: body })
  })
  await page.goto(workloadRoute)
  await page.getByLabel('Requested replicas').fill('5')
  await page.getByRole('button', { name: 'Preview Scale' }).tap()
  const submit = page.getByRole('button', { name: 'Confirm Scale' })
  await expect(submit).toBeEnabled()
  await page.clock.fastForward(61_000)
  await expect(page.getByRole('alert')).toContainText('Cancel and preview again.')
  await expect(submit).toBeDisabled()
  await page.getByRole('button', { name: 'Cancel' }).tap()
  await expect(page.getByLabel('Requested replicas')).toHaveValue('5')
  expect((await simulation.stats()).posts).toBe(0)
})

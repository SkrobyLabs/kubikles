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

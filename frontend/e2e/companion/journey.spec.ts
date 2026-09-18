import { expect, test } from '@playwright/test'
import { installCompanionSimulation } from './fixtures'

test.describe('Companion browser journey (360px simulation)', () => {
  test('removes pairing material before exchange and renders the shipped compact resource list', async ({ page }) => {
    const simulation = await installCompanionSimulation(page)
    await page.goto('/companion/#pair=abcdefghijklmnop')
    await expect(page.getByText('Kubikles', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
    expect(page.url()).not.toContain('#pair=')
    expect((await simulation.stats()).requests[0]).toBe('POST /companion/api/v1/pair')
    await expect(page.locator('.companion-app')).toHaveJSProperty('scrollWidth', await page.locator('.companion-app').evaluate(node => node.clientWidth))
  })

  test('uses browser history for detail and logs while keeping list search and touch navigation usable', async ({ page }) => {
    await installCompanionSimulation(page)
    await page.goto('/companion/')
    await page.getByLabel('Search resources by name').fill('alpha')
    await page.getByRole('button', { name: 'alpha-pod' }).click()
    await expect(page.getByRole('heading', { name: 'alpha-pod' })).toBeVisible()
    await page.getByRole('button', { name: 'Logs' }).click()
    await expect(page.getByRole('heading', { name: 'Logs' })).toBeVisible()
    await expect(page.getByText('synthetic log marker')).toBeVisible()
    await page.getByLabel('Log container').selectOption('init')
    await expect(page.getByText('synthetic init log marker')).toBeVisible()
    await page.getByRole('button', { name: 'Back to pod details' }).click()
    await expect(page.getByRole('heading', { name: 'alpha-pod' })).toBeVisible()
    await page.goBack()
    await expect(page.getByLabel('Search resources by name')).toHaveValue('alpha')
    await page.getByRole('button', { name: 'Resources', exact: true }).click()
    await expect(page.getByRole('navigation', { name: 'Resources navigation' })).toBeVisible()
    await page.getByRole('button', { name: 'Pods' }).click()
    await expect(page.getByRole('navigation', { name: 'Resources navigation' })).toHaveCount(0)
  })

  test('collapses selectors and switches the explicit phone context', async ({ page }) => {
    const simulation = await installCompanionSimulation(page)
    await page.goto('/companion/')
    await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
    await expect(page.getByLabel('Kubernetes context')).toHaveCount(0)
    await expect(page.getByLabel('Namespace', { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Context', exact: true }).click()
    await page.getByLabel('Kubernetes context').selectOption('team/dev')
    await expect(page.getByRole('navigation')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
    await expect.poll(async () => (await simulation.stats()).requests.some(value => value.includes('/resources?context=team%2Fdev'))).toBe(true)
    await expect(page.locator('.companion-location')).toContainText('team/dev')
  })

  test('shows a distinct resource failure without attempting a mutation', async ({ page }) => {
    const simulation = await installCompanionSimulation(page, { failResources: true })
    await page.goto('/companion/')
    await expect(page.getByRole('alert')).toContainText('cluster is unavailable')
    expect((await simulation.stats()).posts).toBe(0)
  })

  test('keeps a cancelled eviction local and submits no mutation', async ({ page }) => {
    const simulation = await installCompanionSimulation(page)
    await page.goto('/companion/')
    await page.getByRole('button', { name: 'alpha-pod' }).click()
    await page.getByRole('button', { name: 'Kill' }).click()
    await expect(page.getByRole('region', { name: 'Kill confirmation' })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).click()
    expect((await simulation.stats()).posts).toBe(0)
  })

  test('submits one deliberate mutation for a double activation and never retries an unknown outcome', async ({ page }) => {
    const simulation = await installCompanionSimulation(page, { unknownEviction: true })
    await page.goto('/companion/')
    await page.getByRole('button', { name: 'alpha-pod' }).click()
    await page.getByRole('button', { name: 'Kill' }).click()
    await page.getByRole('button', { name: 'Confirm Kill' }).dblclick()
    await expect(page.getByText('Outcome unknown; refresh before deciding whether to try again.', { exact: true })).toBeVisible()
    expect((await simulation.stats()).posts).toBe(1)
  })

  test('rejects a delayed stale detail response after browser Back', async ({ page }) => {
    await installCompanionSimulation(page, { delayDetail: true })
    await page.goto('/companion/')
    await page.getByRole('button', { name: 'alpha-pod' }).click()
    await page.goBack()
    await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
    await page.waitForTimeout(400)
    await expect(page.getByRole('heading', { name: 'alpha-pod' })).toHaveCount(0)
  })

  test('restores a scrolled resource list after browser history returns from detail', async ({ page }) => {
    await installCompanionSimulation(page)
    await page.goto('/companion/')
    const target = page.getByRole('button', { name: 'pod-100-with-a-long-synthetic-name' })
    await target.click()
    await expect(page.getByRole('heading', { name: 'pod-100-with-a-long-synthetic-name' })).toBeVisible()
    await page.goBack()
    await expect.poll(() => page.getByLabel('Search resources by name').count()).toBe(1)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
  })

  test('returns to the pairing gate when the service revokes the active session', async ({ page }) => {
    await installCompanionSimulation(page, { revokeResources: true })
    await page.goto('/companion/')
    await expect(page.getByRole('heading', { name: 'Kubikles Companion' })).toBeVisible()
    await expect(page.getByRole('alert')).toContainText('session has ended')
  })

  test('latches offline logout across reload without bootstrapping resource data', async ({ page }) => {
    const simulation = await installCompanionSimulation(page)
    await page.goto('/companion/')
    await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
    const before = (await simulation.stats()).resourceCalls
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'Log out' }).click()
    await expect(page.getByText('Logout is incomplete because Kubikles could not be reached.')).toBeVisible()
    await page.reload()
    await expect(page.getByText('Logout is incomplete. Retry when Kubikles is reachable.')).toBeVisible()
    expect((await simulation.stats()).resourceCalls).toBe(before)
  })
})

import { expect, test, type Page } from '@playwright/test'
import { installCompanionSimulation } from './fixtures'

const controls = (page: Page) => ({
  pod: page.getByRole('button', { name: 'alpha-pod' }),
  kill: page.getByRole('button', { name: 'Kill', exact: true }),
  check: page.getByLabel('I reviewed this target'),
  hold: page.getByRole('button', { name: 'Hold to confirm Kill' }),
  dialog: page.getByRole('dialog', { name: 'Review pod removal' }),
  recheck: page.getByRole('button', { name: 'Recheck pod' }),
})

test('pod review needs a fresh decision, accepts release after holding and cancels a drag off the button', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const simulation = await installCompanionSimulation(page)
  let previews = 0
  const submissions: string[] = []
  await page.route('**/companion/api/v1/pods/eviction-preview?*', async route => {
    const response = await route.fetch()
    const body = await response.json()
    body.data.previewToken = 'preview-' + ++previews
    await route.fulfill({ response, json: body })
  })
  await page.route('**/companion/api/v1/pods/evictions', route => {
    submissions.push(route.request().postDataJSON().previewToken)
    return route.continue()
  })
  const { pod, kill, hold, dialog, check } = controls(page)
  await page.goto('/companion/')
  await pod.tap()
  await kill.tap()
  await expect(dialog).toContainText('Target verified')
  await expect(dialog).toContainText('uid-alpha-pod')
  await expect(dialog).toContainText('No controller owner')
  await expect(hold).toBeDisabled()
  await check.check()
  await expect(hold).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: test.info().outputPath('phone-eviction.png'), scale: 'css' })
  await hold.tap()
  await expect(hold).toHaveText('Hold for 1.2 seconds')
  const box = (await hold.boundingBox())!
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.mouse.move(center.x, center.y)
  await page.mouse.down()
  await expect(hold).toHaveText('Release to confirm')
  await page.mouse.move(center.x, box.y - 10)
  await page.mouse.move(center.x, center.y)
  await page.mouse.up()
  await expect(hold).toHaveAttribute('data-stage', 'waiting')
  expect(submissions).toEqual([])
  await page.mouse.down()
  await expect(hold).toHaveText('Release to confirm')
  expect(submissions).toEqual([])
  await page.mouse.up()
  await expect(page.getByText(/Eviction request accepted/)).toBeVisible()
  expect(submissions).toEqual(['preview-2'])
  expect((await simulation.stats()).posts).toBe(1)
})

test('pod review shows changed, refused and expired previews and supports confirming by exact name', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.clock.install({ time: new Date('2026-12-20T10:00:00Z') })
  let previews = 0
  await page.route('**/companion/api/v1/pods/eviction-preview?*', async route => {
    const response = await route.fetch()
    const body = await response.json()
    previews++
    if (previews === 2) body.data.identity.resourceVersion = '2'
    if (previews === 3) Object.assign(body.data, { allowed: false, reason: 'This pod is terminating.' })
    if (previews === 4) body.data.expiresAt = '2026-12-20T10:01:00Z'
    await route.fulfill({ response, json: body })
  })
  const { pod, kill, hold, dialog, check, recheck } = controls(page)
  await page.goto('/companion/')
  await pod.tap()
  await kill.tap()
  await expect(dialog).toContainText('This pod changed.')
  await expect(hold).toBeDisabled()
  await recheck.tap()
  await expect(dialog).toContainText('This pod is terminating.')
  await expect(hold).toBeDisabled()
  await recheck.tap()
  await check.check()
  await expect(hold).toBeEnabled()
  await page.clock.fastForward(61_000)
  await expect(dialog).toContainText('Review expired')
  await expect(hold).toBeDisabled()
  await recheck.tap()
  await expect(check).not.toBeChecked()
  await check.check()
  await page.getByRole('button', { name: 'Type the pod name instead' }).tap()
  const typed = page.getByLabel('Type alpha-pod to confirm')
  const submit = page.getByRole('button', { name: 'Confirm Kill', exact: true })
  await typed.fill('alpha')
  await expect(submit).toBeDisabled()
  await typed.fill('alpha-pod')
  expect((await simulation.stats()).posts).toBe(0)
  await submit.tap()
  await expect(page.getByText(/Eviction request accepted/)).toBeVisible()
  expect((await simulation.stats()).posts).toBe(1)
})

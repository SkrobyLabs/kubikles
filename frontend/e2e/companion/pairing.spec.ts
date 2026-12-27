import { expect, test, type Page } from '@playwright/test'
import QRCode from 'qrcode'
import { installCompanionSimulation } from './fixtures'

async function ended(page: Page) {
  const simulation = await installCompanionSimulation(page)
  await page.route('**/companion/api/v1/resources?*', route => route.fulfill({
    status: 401, json: { error: { code: 'unauthenticated', message: 'Session ended' } },
  }), { times: 1 })
  await page.goto('/companion/')
  await expect(page.getByRole('heading', { name: 'Session ended' })).toBeVisible()
  return simulation
}

test('after session loss the installed app accepts only a fresh same-origin invitation', async ({ page }) => {
  const simulation = await ended(page)
  await page.getByText('Paste an invitation link').click()
  const input = page.getByLabel('Invitation link', { exact: true })
  const submit = page.getByRole('button', { name: 'Pair this phone' })
  await input.fill('https://other.example/companion/#pair=abcdefghijklmnop')
  await submit.click()
  await expect(page.getByText('Paste a fresh invitation for this Kubikles address.')).toBeVisible()
  await expect(input).toHaveValue('')
  expect((await simulation.stats()).requests.filter(request => request.endsWith('/pair'))).toHaveLength(0)
  await input.fill(new URL('/companion/#pair=abcdefghijklmnop', page.url()).href)
  await submit.click()
  await page.getByRole('button', { name: 'Confirm and continue' }).click()
  await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
  await expect(page).not.toHaveURL(/#pair=/)
  expect((await simulation.stats()).requests.filter(request => request.endsWith('/pair'))).toHaveLength(1)
})

test('scans a real invitation in this browser and releases the camera after pairing', async ({ page }) => {
  const simulation = await ended(page)
  const image = await QRCode.toDataURL(new URL('/companion/#pair=abcdefghijklmnop', page.url()).href, { width: 400 })
  // Substitute the camera hardware only. Run the actual decoder on the QR pixels.
  await page.evaluate(async src => {
    const frame = new Image()
    frame.src = src
    await frame.decode()
    Object.defineProperty(navigator, 'mediaDevices', { value: {
      getUserMedia: async () => ({ getTracks: () => [{ stop: () => { document.body.dataset.camera = 'off' } }] }),
    } })
    Object.defineProperties(HTMLVideoElement.prototype, {
      srcObject: { writable: true, value: null },
      readyState: { value: 4 }, videoWidth: { value: frame.width }, videoHeight: { value: frame.height },
      play: { value: async () => {} },
    })
    const draw = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, source: CanvasImageSource) {
      if (source instanceof HTMLVideoElement) draw.call(this, frame, 0, 0, frame.width, frame.height, 0, 0, frame.width, frame.height)
    }
  }, image)
  await page.getByRole('button', { name: 'Scan invitation QR code' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-camera', 'off')
  await page.getByRole('button', { name: 'Confirm and continue' }).click()
  await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
  await expect(page.locator('body')).toHaveAttribute('data-camera', 'off')
  expect((await simulation.stats()).requests.filter(request => request.endsWith('/pair'))).toHaveLength(1)
  await expect(page).not.toHaveURL(/#pair=/)
})

test('offers the invitation input if camera access is denied', async ({ page }) => {
  await ended(page)
  await page.evaluate(() => Object.defineProperty(navigator, 'mediaDevices', { value: {
    getUserMedia: async () => { throw new DOMException('Permission denied', 'NotAllowedError') },
  } }))
  await page.getByRole('button', { name: 'Scan invitation QR code' }).click()
  await expect(page.getByText(/Camera unavailable/)).toBeVisible()
  await page.getByText('Paste an invitation link').click()
  await expect(page.getByLabel('Invitation link', { exact: true })).toBeVisible()
})

test('an offline logout hides both tabs until either tab can finish signing out', async ({ page }) => {
  const second = await page.context().newPage()
  await installCompanionSimulation(page)
  await installCompanionSimulation(second)
  for (const tab of [second, page]) {
    await tab.goto('/companion/')
    await expect(tab.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
  }
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Log out' }).click()
  await expect(page.getByRole('region', { name: 'Confirm logout' })).toContainText('Simulated phone')
  await page.getByRole('button', { name: 'Confirm log out' }).click()
  await expect(page.getByText('Logout is incomplete because Kubikles could not be reached.')).toBeVisible()
  await expect(second.getByRole('button', { name: 'Retry logout' })).toBeVisible()
  await expect(second.getByRole('button', { name: 'alpha-pod' })).toHaveCount(0)
  await second.route('**/companion/api/v1/logout', route => route.fulfill({ status: 204 }))
  await second.getByRole('button', { name: 'Retry logout' }).click()
  for (const tab of [second, page]) {
    await expect(tab.getByText(/You are logged out/)).toBeVisible()
    await expect(tab.getByRole('button', { name: 'Retry logout' })).toHaveCount(0)
  }
})

test('warns at the top about a short browser lifetime and clears the notice after renewal', async ({ page }) => {
  await installCompanionSimulation(page)
  let checks = 0
  const expiring = new Date(Date.now() + 3 * 86400000).toISOString()
  await page.route('**/companion/api/v1/session', async route => {
    const response = await route.fetch()
    const body = await response.json()
    body.data.cookieExpiresAt = ++checks < 3 ? expiring : new Date(Date.now() + 400 * 86400000).toISOString()
    await route.fulfill({ response, json: body })
  })
  await page.goto('/companion/')
  await expect(page.getByText('Your browser sign-in expires in 3 days.')).toBeInViewport()
  await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, 300))
  const gap = () => page.evaluate(() => document.querySelector('.companion-toolbar')!.getBoundingClientRect().top -
    document.querySelector('.companion-header')!.getBoundingClientRect().bottom)
  await expect.poll(gap).toBeCloseTo(0, 0)
  // Tap the sticky control in place. A locator click can scroll it into the
  // document's padded focus region before dispatching the gesture.
  const tapRenew = async () => {
    const renew = (await page.getByRole('button', { name: 'Renew now' }).boundingBox())!
    await page.touchscreen.tap(renew.x + renew.width / 2, renew.y + renew.height / 2)
  }
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(250)
  await tapRenew()
  await expect(page.getByText(/Renewal failed/)).toBeInViewport()
  await expect.poll(gap).toBeCloseTo(0, 0)
  await tapRenew()
  await expect(page.getByRole('button', { name: 'Renew now' })).toHaveCount(0)
  await expect(page.getByText(/Sign-in renewed until/)).toBeInViewport()
  await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
  await expect.poll(gap).toBeCloseTo(0, 0)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(150)
  expect(checks).toBe(3)
})

test('checks the desktop and phone before reading data or signing out', async ({ page }) => {
  const simulation = await installCompanionSimulation(page)
  await page.setViewportSize({ width: 320, height: 630 })
  await page.goto('/companion/#pair=abcdefghijklmnop')
  const identity = page.getByRole('region', { name: 'Desktop connection' })
  await expect(identity).toContainText('Simulated phone')
  await expect(identity).toContainText('ctx-a')
  await expect(identity).toContainText('159F A123')
  await expect(identity).toContainText('2030')
  await expect(identity).not.toContainText('simulated-csrf')
  await expect(identity).not.toContainText('abcdefghijklmnop')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.screenshot({ path: test.info().outputPath('phone-confirm.png'), fullPage: true })
  expect((await simulation.stats()).resourceCalls).toBe(0)
  await page.getByRole('button', { name: 'Confirm and continue' }).click()
  await page.getByRole('button', { name: 'alpha-pod' }).click()
  await expect(page.getByRole('heading', { name: 'alpha-pod' })).toBeVisible()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(identity).toContainText('159F A123')
  await page.getByRole('button', { name: 'Log out' }).click()
  await expect(page.getByRole('region', { name: 'Confirm logout' })).toContainText('Scan a new invitation')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Log out' })).toBeFocused()
  expect((await simulation.stats()).requests.some(path => path.endsWith('/logout'))).toBe(false)
  await page.getByRole('button', { name: 'Close navigation' }).click()
  await expect(page.getByRole('heading', { name: 'alpha-pod' })).toBeVisible()
})

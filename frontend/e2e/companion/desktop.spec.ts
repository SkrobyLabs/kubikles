import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    companionFixture: { calls: string[]; pair(): void }
  }
}

test.use({ isMobile: false, hasTouch: false, viewport: { width: 911, height: 460 }, deviceScaleFactor: 1.5 })

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const calls = (page: Page) => page.evaluate(() => window.companionFixture.calls)

async function openDialog(page: Page, query = '') {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Windows' } })
  })
  await page.goto('/e2e/companion/desktop.html?' + query)
  await button(page, 'Link phone').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
}

async function expectFullCode(page: Page, name: string) {
  const code = page.getByRole('img', { name, exact: true })
  await expect(code).toBeVisible()
  await expect.poll(() => code.evaluate((canvas: HTMLCanvasElement) => {
    const box = canvas.getBoundingClientRect()
    const body = canvas.closest('.phone-body')!.getBoundingClientRect()
    const pixel = canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data
    return box.width >= 156 && box.top >= body.top && box.bottom <= body.bottom &&
      box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth &&
      box.left >= body.left && box.right <= body.right && canvas.height === canvas.width &&
      pixel[0] === 255 && pixel[1] === 255 && pixel[2] === 255 && pixel[3] === 255
  })).toBe(true)
}

test('guides first setup, verifies HTTPS separately and pairs only after an explicit invitation', async ({ page }) => {
  await openDialog(page)
  await button(page, 'Pair phone').click()
  await expect(button(page, 'Generate certificate')).toBeDisabled()
  await button(page, 'Wi-Fi 192.0.2.20').click()
  await expect(page.getByLabel('Phone HTTPS name or LAN IP')).toHaveValue('192.0.2.20')
  await button(page, 'Generate certificate').click()
  await expect(page.getByText(/Windows Firewall/)).toBeVisible()
  expect(await calls(page)).toEqual(['prepare'])
  await button(page, 'Start companion').click()
  await page.getByText('iPhone and iPad installation help').click()
  await expect(page.getByText(/private, trusted account/)).toBeVisible()
  await button(page, 'Save iPhone profile').click()
  await button(page, 'Check HTTPS').click()
  await expectFullCode(page, 'QR code to open companion HTTPS page')
  expect(await calls(page)).toEqual(['prepare', 'start-managed', 'export-mobileconfig'])
  await button(page, 'It opened without a warning').click()
  await button(page, 'Create invitation').click()
  await expectFullCode(page, 'Pairing QR code')
  await expect(page.getByRole('dialog')).not.toContainText('#pair=')
  await button(page, 'Copy invitation URL').click()
  await expect(button(page, 'Invitation copied')).toBeVisible()
  await page.evaluate(() => window.companionFixture.pair())
  await expect(page.getByText('Phone paired successfully')).toBeVisible()
  await expect(page.locator('canvas')).toHaveCount(0)
  await button(page, 'Done').click()
  await button(page, 'Revoke Test phone · Safari').click()
  await button(page, 'Cancel').click()
  expect(await calls(page)).not.toContain('revoke')
  await button(page, 'Revoke Test phone · Safari').click()
  await button(page, 'Revoke access').click()
  await expect(page.getByText(/No phones are paired/)).toBeVisible()
  await button(page, 'Stop companion').click()
  await button(page, 'Stop and sign out').click()
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible()
  expect(await calls(page)).toEqual(['prepare', 'start-managed', 'export-mobileconfig', 'invite', 'copy', 'revoke', 'stop'])
})

test('shows both whole codes on a small scaled screen and cancels the current invitation on Escape', async ({ page }) => {
  await page.setViewportSize({ width: 683, height: 335 })
  await openDialog(page, 'saved&running')
  await button(page, 'Pair phone').click()
  await expectFullCode(page, 'QR code to open companion HTTPS page')
  await button(page, 'It opened without a warning').click()
  await button(page, 'Create invitation').click()
  await expectFullCode(page, 'Pairing QR code')
  for (let index = 0; index < 7; index++) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => document.activeElement?.closest('dialog') != null || document.activeElement === document.body)).toBe(true)
  }
  await page.keyboard.press('Escape')
  await expect(button(page, 'Pair phone')).toBeVisible()
  expect(await calls(page)).toEqual(['invite', 'cancel-displayed-invitation'])
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, 'Link phone')).toBeFocused()
})

test('fits the code and actions while desktop zoom and window size change', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 670 })
  await openDialog(page, 'saved&running')
  await button(page, 'Pair phone').click()
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.evaluate(() => { document.body.style.zoom = '2' })
  await expectFullCode(page, 'QR code to open companion HTTPS page')
  await expect(button(page, 'Install the certificate')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Verify HTTPS' }).locator('code')).toHaveText('https://192.0.2.20:8443/companion/')
  await expect(page.getByText('If you see a certificate warning, stop here.')).toBeInViewport({ ratio: 1 })
  await button(page, 'It opened without a warning').click()
  await button(page, 'Create invitation').click()
  for (const [width, height, zoom] of [[1366, 670, 2], [1024, 768, 2], [1024, 768, 1.5], [911, 460, 1]]) {
    await page.setViewportSize({ width, height })
    await page.evaluate(value => { document.body.style.zoom = String(value) }, zoom)
    await expectFullCode(page, 'Pairing QR code')
    await expect(page.getByRole('timer')).toBeInViewport({ ratio: 1 })
    await expect(button(page, 'Copy invitation URL')).toBeInViewport({ ratio: 1 })
    await expect(button(page, 'New invitation')).toBeInViewport({ ratio: 1 })
    await expect(button(page, 'Cancel')).toBeInViewport({ ratio: 1 })
    await expect.poll(() => page.getByRole('dialog').evaluate(element =>
      element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight,
    )).toBe(true)
  }
  expect(await calls(page)).toEqual(['invite'])
})

test('keeps the listener indicator accurate after closing the dialog', async ({ page }) => {
  await openDialog(page, 'saved')
  await button(page, 'Pair phone').click()
  await button(page, 'Start companion').click()
  await expectFullCode(page, 'QR code to open companion HTTPS page')
  await page.keyboard.press('Escape')
  await button(page, 'Close').click()
  const launch = button(page, 'Link phone')
  await expect(launch).toHaveText('Link phoneOn')
  await expect(launch).toHaveAccessibleDescription('Companion is running')
  await launch.click()
  await button(page, 'Stop companion').click()
  await button(page, 'Stop and sign out').click()
  await button(page, 'Close').click()
  await expect(launch).toHaveText('Link phone')
  await expect(launch).toHaveAccessibleDescription('Companion is stopped')
  expect(await calls(page)).toEqual(['start-managed', 'stop'])
})

test('updates a saved address without removing its trusted root and confirms removal separately', async ({ page }) => {
  await openDialog(page, 'saved')
  await button(page, 'Manage certificate').click()
  await page.getByLabel('Phone HTTPS name or LAN IP').fill('192.0.2.42')
  await button(page, 'Refresh').click()
  await expect(page.getByLabel('Phone HTTPS name or LAN IP')).toHaveValue('192.0.2.42')
  await button(page, 'Update address').click()
  await expect(page.getByText('Your trusted root is unchanged.')).toBeVisible()
  await button(page, 'Done').click()
  await button(page, 'Manage certificate').click()
  await button(page, 'Remove saved certificate…').click()
  await button(page, 'Cancel').click()
  expect(await calls(page)).toEqual(['prepare'])
  await button(page, 'Remove saved certificate…').click()
  await button(page, 'Remove certificate').click()
  await expect(button(page, 'Generate certificate')).toBeDisabled()
  expect(await calls(page)).toEqual(['prepare', 'reset'])
})

test('expires a code without renewing it, reports clipboard failure and offers recovery', async ({ page }) => {
  await openDialog(page, 'saved&running&short&clipboardError')
  await button(page, 'Pair phone').click()
  await button(page, 'It opened without a warning').click()
  await button(page, 'Create invitation').click()
  await button(page, 'Copy invitation URL').click()
  await expect(page.getByRole('alert')).toContainText('Could not copy')
  await expect(page.getByText('This invitation expired')).toBeVisible()
  await expect(page.locator('canvas')).toHaveCount(0)
  expect(await calls(page)).toEqual(['invite', 'copy'])
  await button(page, 'New invitation').click()
  await expectFullCode(page, 'Pairing QR code')
})

test('keeps supplied certificates available if managed trust is locked', async ({ page }) => {
  await openDialog(page, 'locked')
  await button(page, 'Pair phone').click()
  await expect(page.getByRole('alert')).toContainText('Windows could not unlock')
  await page.getByLabel('Set existing certificate').check()
  await page.getByLabel('Advertised HTTPS origin').fill('https://phone.example:8443')
  await page.getByLabel('Certificate path').fill('C:\\certs\\phone.pem')
  await page.getByLabel('Private key path').fill('C:\\certs\\phone-key.pem')
  await button(page, 'Set certificate').click()
  await button(page, 'Start companion').click()
  await expectFullCode(page, 'QR code to open companion HTTPS page')
  expect(await calls(page)).toEqual(['start-advanced'])
})

test('browses for both TLS files and corrects a port mismatch before starting', async ({ page }) => {
  await openDialog(page)
  await button(page, 'Pair phone').click()
  await page.getByLabel('Set existing certificate').check()
  await page.getByLabel('Advertised HTTPS origin').fill('https://phone.example:9443')
  await button(page, 'Browse for certificate').click()
  await expect(page.getByLabel('Certificate path')).toHaveValue('C:\\TLS Files\\phone.pem')
  await button(page, 'Browse for private key').click()
  await expect(page.getByLabel('Private key path')).toHaveValue('C:\\TLS Files\\phone-key.pem')
  await button(page, 'Set certificate').click()
  await expect(page.getByRole('alert')).toContainText('Use port 8443')
  await page.getByLabel('Bind address').fill('0.0.0.0:9443')
  await button(page, 'Set certificate').click()
  await expect(page.getByText(/every network interface on port 9443/)).toBeVisible()
  expect(await calls(page)).toEqual(['browse-certificatePath', 'browse-privateKeyPath'])
  await button(page, 'Start companion').click()
  expect(await calls(page)).toEqual(['browse-certificatePath', 'browse-privateKeyPath', 'start-advanced'])
})

test('keeps a pasted path after the user cancels the native chooser', async ({ page }) => {
  await openDialog(page, 'cancelBrowse')
  await button(page, 'Manage certificate').click()
  await page.getByLabel('Set existing certificate').check()
  const field = page.getByLabel('Certificate path')
  await field.fill('C:\\Certificates\\existing.pem')
  await button(page, 'Browse for certificate').click()
  await expect(field).toHaveValue('C:\\Certificates\\existing.pem')
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await calls(page)).toEqual(['browse-certificatePath'])
})

test('exports a managed public certificate without disconnecting phones', async ({ page }) => {
  await openDialog(page, 'saved&running')
  await button(page, 'Manage certificate').click()
  await button(page, 'Save certificate (.cer)').click()
  await button(page, 'Save iPhone profile').click()
  await button(page, 'Back').click()
  await expect(page.getByText('Running', { exact: true })).toBeVisible()
  expect(await calls(page)).toEqual(['export-cer', 'export-mobileconfig'])
})

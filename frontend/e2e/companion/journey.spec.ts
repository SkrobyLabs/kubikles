import { expect, test } from '@playwright/test'
import { installCompanionSimulation } from './fixtures'

test.describe('Companion browser journey (360px simulation)', () => {
  test('removes pairing material before exchange and renders the shipped compact resource list', async ({ page }) => {
    const simulation = await installCompanionSimulation(page)
    await page.goto('/companion/#pair=abcdefghijklmnop')
    await expect(page.getByRole('heading', { name: 'Confirm desktop' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Desktop connection' })).toContainText('ctx-a')
    expect((await simulation.stats()).resourceCalls).toBe(0)
    await expect(page.getByRole('navigation')).toHaveCount(0)
    await page.getByRole('button', { name: 'Confirm and continue' }).click()
    await expect(page.getByText('Kubikles', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
    expect(page.url()).not.toContain('#pair=')
    expect((await simulation.stats()).requests[0]).toBe('POST /companion/api/v1/pair')
    await expect(page.locator('.companion-app')).toHaveJSProperty('scrollWidth', await page.locator('.companion-app').evaluate(node => node.clientWidth))
  })

  test('accepts a fresh invitation after rejection in the same document and exchanges it only once', async ({ page }) => {
    await installCompanionSimulation(page)
    const expiredInvitation = 'expired-invitation-1234'
    const freshInvitation = 'fresh-invitation-5678'
    const invitations: string[] = []
    let releaseFreshPairing!: () => void
    const freshPairingReady = new Promise<void>(resolve => { releaseFreshPairing = resolve })
    await page.route('**/companion/api/v1/pair', async route => {
      const invitation = route.request().postDataJSON().invitation
      invitations.push(invitation)
      if (invitation === expiredInvitation) {
        await route.fulfill({ status: 410, json: { error: { code: 'invitation_unavailable', message: 'This invitation has expired.', retryable: false } } })
        return
      }
      await freshPairingReady
      await route.continue()
    })

    try {
      await page.goto(`/companion/#pair=${expiredInvitation}`)
      await expect(page.getByRole('alert')).toContainText('Create a fresh invitation in Kubikles.')
      expect(page.url()).not.toContain('#pair=')
      const originalDocument = await page.evaluateHandle(() => document)

      await page.evaluate(invitation => { window.location.hash = `pair=${invitation}` }, freshInvitation)
      await expect.poll(() => invitations).toEqual([expiredInvitation, freshInvitation])
      expect(page.url()).not.toContain('#pair=')

      // Re-deliver the fragment while its exchange is still pending, including
      // duplicate notifications as well as the browser's queued hashchange.
      await page.evaluate(invitation => {
        window.location.hash = `pair=${invitation}`
        window.dispatchEvent(new HashChangeEvent('hashchange'))
        window.dispatchEvent(new HashChangeEvent('hashchange'))
      }, freshInvitation)
      await expect(page).not.toHaveURL(/#pair=/)
      releaseFreshPairing()
      await page.getByRole('button', { name: 'Confirm and continue' }).click()

      await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
      expect(invitations).toEqual([expiredInvitation, freshInvitation])
      expect(await page.evaluate(original => document === original, originalDocument)).toBe(true)
      await originalDocument.dispose()
    } finally {
      releaseFreshPairing()
    }
  })

  test('uses browser history for detail and logs while keeping list search and touch navigation usable', async ({ page }) => {
    await installCompanionSimulation(page)
    await page.goto('/companion/')
    await page.getByLabel('Search resources by name').fill('alpha')
    await page.getByRole('button', { name: 'alpha-pod' }).click()
    await expect(page.getByRole('heading', { name: 'alpha-pod' })).toBeVisible()
    await page.getByRole('button', { name: 'Logs', exact: true }).click()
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
    await page.getByRole('navigation').getByRole('button', { name: 'Pods' }).click()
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
    await expect(page.locator('.companion-location')).toContainText('ctx-a')
    await page.getByRole('button', { name: 'Use team/dev' }).click()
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
    await expect(page.getByRole('button', { name: 'Confirm Kill' })).toBeDisabled()
    await page.getByLabel('I reviewed this target').check()
    const confirm = page.getByRole('button', { name: 'Confirm Kill' })
    await confirm.dblclick()
    expect((await simulation.stats()).posts).toBe(0)
    await confirm.focus()
    await page.keyboard.down('Space')
    await expect(confirm).toHaveText('Release to confirm')
    expect((await simulation.stats()).posts).toBe(0)
    await page.keyboard.up('Space')
    await expect(page.getByText('Outcome unknown; refresh before deciding whether to try again.', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Kill', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Back to resource list' }).tap()
    await page.getByRole('button', { name: 'sparse-pod' }).tap()
    await expect(page.getByRole('heading', { name: 'sparse-pod' })).toBeVisible()
    await page.getByRole('button', { name: 'Back to resource list' }).tap()
    await page.getByRole('button', { name: 'alpha-pod' }).tap()
    await expect(page.getByText('Outcome unknown; refresh before deciding whether to try again.', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Kill', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Check pod status' }).click()
    await expect(page.getByText(/pod was still present when checked/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Kill', exact: true })).toBeVisible()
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
    await page.locator('.companion-resource-list li').first().waitFor()
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2 - innerHeight / 2))
    await target.click()
    await expect(page.getByRole('heading', { name: 'pod-100-with-a-long-synthetic-name' })).toBeVisible()
    await page.goBack()
    await expect.poll(() => page.getByLabel('Search resources by name').count()).toBe(1)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
    await expect(target).toBeInViewport()
  })

  test('returns to the pairing gate when the service revokes the active session', async ({ page }) => {
    await installCompanionSimulation(page, { revokeResources: true })
    await page.goto('/companion/')
    await expect(page.getByRole('heading', { name: 'Kubikles Companion' })).toBeVisible()
    await expect(page.getByRole('alert')).toContainText('session has ended')
  })

  test('latches offline logout across reload and reopening without bootstrapping resource data', async ({ page }) => {
    const simulation = await installCompanionSimulation(page)
    await page.goto('/companion/')
    await expect(page.getByRole('button', { name: 'alpha-pod' })).toBeVisible()
    const before = (await simulation.stats()).resourceCalls
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'Log out' }).click()
    await page.getByRole('button', { name: 'Confirm log out' }).click()
    await expect(page.getByText('Logout is incomplete because Kubikles could not be reached.')).toBeVisible()
    await page.reload()
    await expect(page.getByText('Logout is incomplete. Retry when Kubikles is reachable.')).toBeVisible()
    expect((await simulation.stats()).resourceCalls).toBe(before)
    const reopened = await page.context().newPage()
    await page.close()
    const requests: string[] = []
    reopened.on('request', request => {
      if (request.url().includes('/companion/api/')) requests.push(request.url())
    })
    await reopened.goto('/companion/')
    await expect(reopened.getByRole('button', { name: 'Retry logout' })).toBeVisible()
    expect(requests).toEqual([])
  })
})

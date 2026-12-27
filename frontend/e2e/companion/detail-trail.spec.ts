import { expect, test, type Page } from '@playwright/test'
import { installCompanionSimulation } from './fixtures'

const pods = { group: '', version: 'v1', resource: 'pods', kind: 'Pod', label: 'Pods', namespaced: true }
const deployment = { ...pods, group: 'apps', resource: 'deployments', kind: 'Deployment', label: 'Deployments' }
const nodes = { ...pods, resource: 'nodes', kind: 'Node', label: 'Nodes', namespaced: false }

async function install(page: Page) {
  const simulation = await installCompanionSimulation(page)
  const requests: URLSearchParams[] = []
  const owner = { kind: 'Deployment', apiVersion: 'apps/v1', name: 'web', uid: 'uid-web', controller: true }
  let replaced = false
  await page.route('**/companion/api/v1/kinds?*', route => route.fulfill({ json: { data: {
    kinds: [pods, deployment, { ...deployment, group: 'other.example.org' }, nodes],
  } } }))
  await page.route('**/companion/api/v1/resource?*', async route => {
    const query = new URL(route.request().url()).searchParams
    requests.push(query)
    if (query.get('resource') === 'nodes') {
      const identity = { context: 'ctx-a', group: '', version: 'v1', resource: 'nodes', namespace: '', name: 'simulated-node', uid: 'node-id', resourceVersion: '233' }
      return route.fulfill({ json: { data: { identity, kind: nodes, metadata: { ...identity, creationTimestamp: '' } } } })
    }
    const response = await route.fetch()
    const body = await response.json()
    const detail = body.data
    if (query.get('resource') === 'pods') {
      detail.pod.owner = owner
      detail.metadata.ownerReferences = [owner]
      detail.pod.containers[1].lastState = { terminated: { reason: 'Error', exitCode: 42, message: 'Init error' } }
      detail.pod.containers[1].restarts = 1
      detail.metadata.labels = Object.fromEntries(Array.from({ length: 30 }, (_, i) => ['test-' + i, 'label ' + i]))
      detail.status = { linked: [owner], reasons: Array.from({ length: 50 }, () => 'Long field content') }
    }
    if (replaced && query.get('resource') === 'deployments') detail.identity.uid = 'replacement'
    await route.fulfill({ response, json: body })
  })
  await page.goto('/companion/')
  await page.getByRole('button', { name: 'alpha-pod' }).tap()
  await expect(page.getByRole('heading', { name: 'alpha-pod' })).toBeVisible()
  return { simulation, requests, replaceOwner() { replaced = true } }
}

test('a verified owner and a named node keep their identity and their return path', async ({ page }) => {
  const { requests, replaceOwner } = await install(page)
  const owner = page.getByRole('button', { name: 'Deployment/web', exact: true })
  const back = page.getByRole('button', { name: 'Back to pod details' })
  await owner.tap()
  await expect(page.getByRole('heading', { name: 'web' })).toBeVisible()
  expect(Object.fromEntries(requests.at(-1)!)).toMatchObject({ group: 'apps', version: 'v1', resource: 'deployments', namespace: 'acceptance', uid: 'uid-web' })
  await back.tap()
  await expect(owner).toBeFocused()
  const node = page.getByRole('button', { name: /simulated-node/ })
  await node.tap()
  await expect(page).toHaveURL(/uid=node-id/)
  await expect(page.locator('.phone-resource-identity')).toContainText('Cluster-wide')
  await page.getByRole('button', { name: 'Resource identity' }).tap()
  await expect(page.getByText('Linked by name. Verify the UID.')).toBeVisible()
  await page.getByRole('button', { name: 'Refresh details' }).tap()
  await expect.poll(() => Object.fromEntries(requests.at(-1)!)).toMatchObject({ resource: 'nodes', namespace: '', uid: 'node-id' })
  await back.tap()
  await expect(node).toBeFocused()
  replaceOwner()
  await owner.tap()
  await expect(page.getByRole('alert')).toContainText('This resource was replaced')
  await expect(page.getByLabel('Resource details')).toHaveCount(0)
  await back.tap()
  await expect(owner).toBeFocused()
})

test('Back from a nested reference restores disclosures and the same on-screen field', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await install(page)
  await page.getByText('Labels', { exact: true }).tap()
  await page.getByText('Status', { exact: true }).tap()
  const link = page.getByRole('button', { name: /status.linked/ })
  await link.evaluate(element => element.scrollIntoView({ block: 'center' }))
  const before = (await link.boundingBox())!
  await expect(page.locator('.phone-resource-identity')).toBeInViewport()
  expect((await page.getByRole('button', { name: 'Resource identity' }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await expect(page.locator('.phone-resource-identity')).toContainText('Pod · alpha-pod')
  await expect(page.locator('.phone-resource-identity')).toContainText('ctx-a · acceptance')
  await link.tap()
  await expect(page.locator('.phone-resource-identity')).toContainText('Deployment · web')
  await page.goBack()
  await expect(link).toBeFocused()
  await expect.poll(async () => Math.abs((await link.boundingBox())!.y - before.y)).toBeLessThan(3)
  await expect(page.locator('[data-disclosure=Labels] pre')).toContainText('label 29')
  await page.screenshot({ path: test.info().outputPath('phone-field.png'), scale: 'css' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('the last exit opens previous logs directly and Back returns to that container', async ({ page }) => {
  const { simulation } = await install(page)
  await page.getByText('init', { exact: true }).tap()
  await page.getByText('Last exit · Error · 42').tap()
  const logs = page.getByRole('button', { name: 'Previous logs for init' })
  await logs.scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('phone-exit.png'), scale: 'css' })
  await logs.tap()
  await expect(page.getByLabel('Log container')).toHaveValue('init')
  await expect(page.getByLabel('Previous container')).toBeChecked()
  await expect(page.getByLabel('Log output')).toContainText('synthetic init log marker')
  const requests = (await simulation.stats()).requests.filter(url => url.includes('/pods/logs?'))
  expect(requests).toHaveLength(1)
  expect(requests[0]).toContain('previous=true')
  expect(requests[0]).toContain('container=init')
  await page.getByRole('button', { name: 'Back to pod details' }).tap()
  await expect(logs).toBeFocused()
  await expect(page.getByText('Init error')).toBeVisible()
  await page.goForward()
  await expect(page.getByLabel('Log container')).toHaveValue('init')
  await expect(page.getByLabel('Previous container')).toBeChecked()
  expect((await simulation.stats()).posts).toBe(0)
})

test('phone logs preserve source choices and separate stream control from reading position', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await install(page)
  await page.getByRole('button', { name: 'Logs', exact: true }).tap()
  const source = page.locator('.phone-log-source')
  const options = page.getByRole('button', { name: 'Options' })
  const output = page.getByLabel('Log output')
  await expect(source).toHaveText('History')
  await page.getByRole('button', { name: 'Start follow' }).tap()
  await expect(output).toContainText('Simulated line 70')
  await output.press('Home')
  await expect(page.getByText('Scroll paused')).toBeVisible()
  await expect(source).toHaveText('Live')
  await expect(page.getByRole('button', { name: 'Jump to latest' })).toContainText(/\d+ new/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await expect(page.getByLabel('Log container')).toBeInViewport({ ratio: 1 })
  await output.press('End')
  await expect(page.getByText('At latest')).toBeVisible()
  await page.setViewportSize({ width: 640, height: 320 })
  await expect.poll(() => output.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(5)
  await page.getByRole('button', { name: 'Stop follow' }).tap()
  await page.getByLabel('Log container').selectOption('init')
  await options.tap()
  await page.getByLabel('Previous container').check()
  await page.getByLabel('Wrap lines').uncheck()
  await expect(source).toHaveText('Previous')
  await page.goBack()
  await expect(page.getByRole('button', { name: 'Logs', exact: true })).toBeVisible()
  await page.goForward()
  await expect(source).toHaveText('Previous')
  await expect(page.getByLabel('Log container')).toHaveValue('init')
  await expect(output).toHaveAttribute('data-wrap', 'false')
  await expect(page.getByRole('button', { name: 'Start follow' })).toBeDisabled()
})

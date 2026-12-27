import { expect, test } from '@playwright/test';
import { launch } from './bridge';

const mapping = { id: 'web', context: 'example', namespace: 'apps', resourceName: 'api-service', resourceType: 'service',
    label: 'Customer API', localPort: 8080, remotePort: 80, localAddress: '127.0.0.1', https: false,
    keepAlive: true, autoStart: false, favorite: false };
const forwardFixtures = { GetPortForwardConfigs: [mapping], GetActivePortForwards: [], GetForwardTargetPorts: { __responses: [[80, 443]] },
    UpdatePortForwardConfig: { __responses: [null] }, CheckPortForwardBinding: 14001 };

test('a failed forward reopens with the same target, a free loopback suggestion and retry', async ({ page }) => {
    await launch(page, 'portforwards', 'desktop', { ...forwardFixtures, StartPortForward: { __responses: [{ __fail: 'local port already in use' }, null] } });
    await page.getByRole('button', { name: 'Start api-service · 127.0.0.1:8080' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit port forward' });
    await expect(dialog).toContainText('service/api-service:80');
    await expect(dialog).toContainText('local port already in use');
    await dialog.getByRole('button', { name: 'Use 14001' }).click();
    await dialog.getByLabel('Loopback address').selectOption('::1');
    await dialog.getByLabel('Browser scheme').selectOption('https');
    await dialog.getByRole('button', { name: 'Review and start' }).click();
    await expect(page.getByRole('dialog')).toContainText('https://[::1]:14001');
    await page.getByRole('button', { name: 'Start forward', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const calls = await page.evaluate(() => (window as any).fixtureCalls);
    expect(calls.UpdatePortForwardConfig[0][0]).toMatchObject({ ...mapping, localAddress: '::1', localPort: 14001, https: true });
    expect(calls.StartPortForward).toEqual([['web'], ['web']]);
});

test('new forward uses context-specific discovery, retains manual ports and retries a saved ID once', async ({ page }) => {
    await launch(page, 'portforwards', 'desktop', { ...forwardFixtures,
        AddPortForwardConfig: { __responses: [{ id: 'created' }] },
        StartPortForward: { __responses: [{ __fail: 'listener race' }, null] } });
    await page.getByRole('button', { name: 'Add Port Forward' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Namespace', { exact: true }).fill('payments');
    await dialog.getByLabel('Kind').selectOption('service');
    await dialog.getByLabel('Resource name').fill('test-web');
    await expect(dialog.getByLabel('Remote port')).toHaveValue('80');
    await dialog.getByLabel('Remote port').fill('8123');
    await dialog.getByRole('button', { name: 'Review and start' }).click();
    await dialog.getByRole('button', { name: 'Start forward' }).click();
    await expect(dialog).toContainText('listener race');
    await expect(dialog).toContainText('service/test-web:8123');
    await dialog.getByRole('button', { name: 'Review and start' }).click();
    await dialog.getByRole('button', { name: 'Start forward' }).click();
    await expect(dialog).toHaveCount(0);
    const calls = await page.evaluate(() => (window as any).fixtureCalls);
    expect(calls.GetForwardTargetPorts.at(-1)).toEqual(['example', 'payments', 'service', 'test-web']);
    expect(calls.AddPortForwardConfig).toHaveLength(1);
    expect(calls.UpdatePortForwardConfig[0][0]).toMatchObject({ id: 'created', remotePort: 8123 });
    expect(calls.StartPortForward).toEqual([['created'], ['created']]);
});

test('stop during reconnect only targets the selected listener', async ({ page }) => {
    const other = { ...mapping, id: 'second', localPort: 8001 };
    await launch(page, 'portforwards', 'desktop', { GetPortForwardConfigs: [mapping, other], GetActivePortForwards: [
        { config: mapping, status: 'reconnecting' }, { config: other, status: 'running' },
    ], StopPortForward: { __responses: [null] } });
    await page.getByRole('button', { name: 'Stop api-service · 127.0.0.1:8080' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).fixtureCalls.StopPortForward)).toEqual([['web']]);
});

test('ingress preview compares conflicting controllers, DNS cleanup and discovered coverage before start', async ({ page }) => {
    const controller = { namespace: 'gateway', name: 'edge', type: 'traefik', httpPort: 8080, httpsPort: 8443 };
    const first = { id: 'one', label: 'One', context: 'example', controller, domains: ['dev.example.org'],
        status: 'error', active: false, cleanupPending: true };
    const second = { ...first, id: 'two', label: 'Two', domains: ['api.dev.example.org'], cleanupPending: false, status: 'stopped',
        controller: { ...controller, name: 'other-controller' } };
    await launch(page, 'ingressforwards', 'desktop', { ListIngressForwardProfiles: [first, second],
        DiscoverIngressForwardProfile: { controller, domains: ['dev.example.org'], hostnames: ['a.dev.example.org', 'b.dev.example.org'] } });
    await expect(page.getByText('Review pending DNS cleanup')).toBeVisible();
    await expect(page.getByText('Compare competing listeners')).toBeVisible();
    await page.getByRole('button', { name: 'Add ingress forward' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('2 known hosts covered');
    await expect(dialog).toContainText('80 → 8080');
    await expect(dialog).toContainText('Cleanup pending');
    await expect(dialog.getByRole('table', { name: 'Forward listeners and suffixes' })).toContainText('overlaps');
    expect(await page.evaluate(() => (window as any).forwarding.starts)).toBe(0);
});

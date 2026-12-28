import { expect, test, type Page } from '@playwright/test';
import { launch } from './bridge';

const meta = (name: string, namespace = 'default') => ({ name, namespace, uid: name + '-uid', resourceVersion: '12', creationTimestamp: '2026-05-01T00:00:00Z' });
const clickRow = async (page: Page, name: string) => {
    await page.locator('.inspection-list tbody tr').filter({ hasText: name }).first().click();
};

const claim = { metadata: meta('orders-data'), spec: { storageClassName: 'fast', resources: { requests: { storage: '25Gi' } } }, status: { phase: 'Pending' } };
const fast = { metadata: { ...meta('fast', ''), annotations: { 'storageclass.kubernetes.io/is-default-class': 'true' } }, parameters: { tier: 'ssd' },
    provisioner: 'csi.example', volumeBindingMode: 'WaitForFirstConsumer', allowVolumeExpansion: true };
const slow = { ...fast, metadata: meta('archive', ''), parameters: { tier: 'hdd' } };
const driver = { metadata: meta('csi.example', ''), spec: { volumeLifecycleModes: ['Persistent'] } };
const csi = { metadata: meta('worker-a', ''), spec: { drivers: [{ name: 'csi.example', nodeID: 'worker-123',
    topologyKeys: ['region', 'zone'], allocatable: { count: 0 } }] } };
const fixtures = {
    ListStorageClasses: [slow, fast], ListCSIDrivers: [driver], GetStorageClass: fast,
    ListCSINodes: [csi, { metadata: meta('worker-b', ''), spec: { drivers: [] } }],
    ListNodes: ['worker-a', 'worker-b', 'worker-c'].map(name => ({ metadata: meta(name, '') })),
};

test('pending claim pairs waiting pod with mount path and exact provisioning event', async ({ page }) => {
    const event = { metadata: meta('volume-event'), involvedObject: { kind: 'PersistentVolumeClaim', ...meta('orders-data') },
        type: 'Warning', reason: 'ProvisioningFailed', message: 'Storage pool exhausted' };
    await launch(page, 'pvcs', 'desktop', { ...fixtures, ListPVCs: [claim],
        ListEvents: [event, { ...event, involvedObject: { ...event.involvedObject, uid: 'old' }, message: 'Wrong UID' }],
        ListPods: [{ metadata: meta('orders-0'), spec: {
            volumes: [{ name: 'data', persistentVolumeClaim: { claimName: 'orders-data' } }],
            containers: [{ name: 'orders', volumeMounts: [{ name: 'data', mountPath: '/var/lib/orders' }] }],
        } }] });
    await expect(page.locator('.inspection-list tbody')).toContainText('25Gi');
    await page.getByRole('button', { name: 'Mounts', exact: true }).click();
    const usage = page.getByRole('table', { name: 'Claim usage' });
    await expect(usage).toContainText('orders-0');
    await usage.getByText('default/orders-data').click();
    await expect(page.getByRole('table', { name: 'Declared mounts' })).toContainText('/var/lib/orders');
    await expect(page.getByText('Storage pool exhausted')).toBeVisible();
    await expect(page.getByText('Wrong UID')).toHaveCount(0);
    await expect(page.getByText(/WaitForFirstConsumer/)).toBeVisible();
});

test('released volume retains the old identity when a replacement claim reuses its name', async ({ page }) => {
    await launch(page, 'pvs', 'desktop', { ListPVs: [{ metadata: meta('pv-1', ''), status: { phase: 'Released' },
        spec: { persistentVolumeReclaimPolicy: 'Retain', capacity: { storage: '25Gi' }, claimRef: { ...meta('orders-data'), uid: 'old-uid' } } }],
        GetPVCYaml: JSON.stringify(claim) });
    await page.getByRole('button', { name: 'By phase' }).click();
    const group = page.getByRole('table', { name: 'Released volumes' });
    await expect(group).toContainText('old-uid');
    await group.getByText('pv-1').click();
    await expect(page.getByText(/current claim has a different UID/)).toBeVisible();
    await expect(page.getByText('Inspect matching claim')).toHaveCount(0);
});

test('a default class stays visible and comparison isolates changed parameters', async ({ page }) => {
    await launch(page, 'storageclasses', 'desktop', fixtures);
    await page.locator('.inspection-list button').filter({ hasText: /^Compare$/ }).first().click();
    await expect(page.getByLabel('Base class')).toHaveValue('fast-uid');
    const diff = page.getByRole('table', { name: 'Changed fields' });
    await expect(diff).toContainText('tier');
    await expect(diff).not.toContainText('volumeBindingMode');
    await page.getByLabel('Compare with').selectOption('fast-uid');
    await expect(page.getByLabel('Base class')).toHaveValue('archive-uid');
});

test('CSI coverage separates unsupported lifecycle modes from absent registrations', async ({ page }) => {
    await launch(page, 'csidrivers', 'desktop', fixtures);
    await page.getByRole('button', { name: 'Coverage' }).click();
    const coverage = page.getByRole('table', { name: 'Declared lifecycle support' });
    await expect(coverage).toContainText('Unsupported');
    await expect(coverage).toContainText('archive');
    await coverage.getByText('csi.example').click();
    const matrix = page.getByRole('table', { name: 'Driver registrations' });
    await expect(matrix).toContainText('No CSINode');
    await expect(matrix).toContainText('Not registered');
    await page.getByText('Gaps only').click();
    await expect(matrix).not.toContainText('worker-a');
});

test('CSI node matrix opens topology keys and retains an explicit zero limit', async ({ page }) => {
    await launch(page, 'csinodes', 'desktop', fixtures);
    await page.getByRole('button', { name: 'Matrix' }).click();
    await page.getByLabel('csi.example on worker-a · 0').click();
    await expect(page.getByText('Topology keys · region, zone')).toBeVisible();
    await expect(page.getByText('Volume limit · 0')).toBeVisible();
});

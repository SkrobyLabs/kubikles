import { expect, test, type Page } from '@playwright/test';
import { launch } from './bridge';

const meta = (name: string, namespace = 'default') => ({ name, namespace, uid: name + '-uid', resourceVersion: '12', creationTimestamp: '2026-05-01T00:00:00Z' });
const clickRow = async (page: Page, name: string) => {
    await page.locator('.inspection-list tbody tr').filter({ hasText: name }).first().click();
};

const definition = {
    metadata: meta('widgets.platform.test', ''), spec: { group: 'platform.test', names: { kind: 'Widget', plural: 'widgets' },
        scope: 'Namespaced', versions: [
            { name: 'v0', served: false, storage: true },
            { name: 'v1beta1', served: true, deprecated: true, additionalPrinterColumns: [{ name: 'Old field' }] },
            { name: 'v1', served: true, additionalPrinterColumns: [{ name: 'Phase' }] },
        ] },
    status: { storedVersions: ['v0'] },
};
const item = {
    metadata: { ...meta('widget-a'), generation: 4 }, apiVersion: 'platform.test/v1', kind: 'Widget',
    status: { observedGeneration: 4, phase: 'Progressing', old: 'prior', conditions: [
        { type: 'Ready', status: 'True', observedGeneration: 2, reason: 'Synced', message: 'Earlier generation was ready' },
        { type: 'Updated', status: 'True', reason: 'Reconciled', message: 'Accepted' },
    ] },
};
const fixtures = {
    ListCRDs: [definition], ListCustomResources: [item],
    GetCRDViewInfo: { __responses: ['Phase', 'Old field'].map((name, i) => ({ storage: 'v0', served: ['v1beta1', 'v1'], namespaced: true,
        columns: [{ name, type: 'string', jsonPath: i ? '.status.old' : '.status.phase' }] })) },
};

test('definitions distinguish stored versions and browse only served versions with the matching printer fields', async ({ page }) => {
    await launch(page, 'crds', 'desktop', fixtures);
    await page.getByRole('button', { name: 'API groups', exact: true }).click();
    const versions = page.getByRole('table', { name: 'Versions of Widget' });
    await expect(versions.getByRole('row').filter({ hasText: 'v0' })).toContainText('Storage');
    await expect(versions.getByText('Browse v0')).toHaveCount(0);
    await versions.getByText('Browse v1', { exact: true }).click();
    await expect(page.getByLabel('Served version')).toHaveValue('v1');
    await expect(page.locator('.inspection-list tbody')).toContainText('Progressing');
    await page.getByLabel('Served version').selectOption('v1beta1');
    await expect(page.locator('.inspection-list tbody')).toContainText('prior');
    const calls = await page.evaluate(() => (window as any).fixtureCalls.GetCRDViewInfo);
    expect(calls).toEqual([['platform.test', 'v1', 'widgets'], ['platform.test', 'v1beta1', 'widgets']]);
});

test('instance shows condition generation, scope and an explicit fallback to resource status', async ({ page }) => {
    await launch(page, 'crds', 'desktop', fixtures);
    await clickRow(page, 'Widget');
    await page.getByText('Browse v1', { exact: true }).click();
    await clickRow(page, 'widget-a');
    await expect(page.getByText('platform.test/v1', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Observed 2 · current 4 · Behind')).toBeVisible();
    await expect(page.getByText('Earlier generation was ready')).toBeVisible();
    await page.getByText('Reconciled', { exact: true }).click();
    await expect(page.getByText(/from resource status/)).toBeVisible();
});

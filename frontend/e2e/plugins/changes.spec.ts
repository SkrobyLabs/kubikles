import { expect, test, type Page } from '@playwright/test';
import { launch } from './bridge';

const meta = (name: string, namespace = 'default') => ({ name, namespace, uid: name + '-uid', resourceVersion: '12', creationTimestamp: '2026-05-01T00:00:00Z' });
const clickRow = async (page: Page, name: string) => {
    await page.locator('.inspection-list tbody tr').filter({ hasText: name }).first().click();
};


test('creation keeps the edited destination, links dry-run errors and preserves the rejected draft', async ({ page }) => {
    await launch(page, 'deployments', 'desktop', {
        CheckManifest: { __responses: [[{ field: 'spec.template.spec.containers[0].image', message: 'Image required' }], []] },
        CreateResourceYAML: { __responses: [{ __fail: 'already exists' }, null] },
    });
    await expect(page.locator('.inspection-list')).toBeVisible();
    await page.keyboard.press('Control+Shift+p');
    const input = page.getByRole('combobox', { name: 'Search commands and resources' });
    await input.fill('Create resource');
    await input.press('Enter');
    const modal = page.getByRole('dialog', { name: 'Create resource' });
    await expect(modal.locator('.monaco-editor .view-lines').first()).toContainText('Deployment');
    await modal.getByLabel('Resource name').fill('shop.a');
    await modal.getByLabel('Destination namespace').fill('orders');
    await expect(modal.locator('.draft-target')).toContainText('example / orders / Deployment / shop.a');
    await modal.getByText('Server dry run', { exact: true }).click();
    await modal.getByRole('button', { name: /Line 18 .*Image required/ }).click();
    await modal.getByText('Server dry run', { exact: true }).click();
    await expect(modal.getByText('Server dry run passed')).toBeVisible();
    await modal.getByLabel('Resource name').fill('z');
    await expect(modal.getByText('Server dry run passed')).toHaveCount(0);
    await modal.getByText('Review creation').click();
    await expect(modal.getByLabel('Resource name')).toBeDisabled();
    await expect(modal.locator('.draft-target')).toContainText('example / orders / Deployment / z');
    await modal.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(modal.getByText(/already exists/)).toBeVisible();
    await expect(modal.getByLabel('Destination namespace')).toHaveValue('orders');
    await modal.getByLabel('Resource name').fill('z.b');
    await modal.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+Enter');
    await modal.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(modal).toHaveCount(0);
    const calls = await page.evaluate(() => (window as any).fixtureCalls.CreateResourceYAML);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(['example', expect.stringContaining('name: z.b')]);
    expect(calls[1][1]).toContain('namespace: orders');
});

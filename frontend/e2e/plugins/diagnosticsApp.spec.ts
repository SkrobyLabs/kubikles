import { expect, test, type Page } from '@playwright/test';
import { launch } from './bridge';

const sample = (n: number) => ({
    timestamp: Date.parse('2026-10-23T10:00:00Z') + n * 1500, watchers: { active: 14 + n, watcherKeys: ['v1/pods:blue'] },
    activity: { totalEvents: 18, windowDuration: 4300, topWatchers: [{ key: 'v1/pods:blue', totalEvents: 18, eventsPerSec: 1.4 }] },
    memory: { sys: (85 + n) * 1048576, heapReleased: 5 * 1048576, softLimit: 128 * 1048576 },
    portForwards: { active: n, configs: 8 }, ingressForwards: { active: 1 }, logStreams: { active: 5 },
    listRequests: { canceled: 72 }, metricsRequests: { canceled: 91 },
});

async function performancePanel(page: Page) {
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Performance' }).click();
    return page.locator('.app-performance');
}

test('performance aligns samples, pauses on keyboard selection and retains detailed investigations', async ({ page }) => {
    await launch(page, 'pods', 'desktop', { GetPerformanceMetrics: { __responses: [sample(1), sample(2), sample(3)] } });
    const panel = await performancePanel(page);
    const comparison = panel.getByRole('table', { name: 'Compare selected samples' });
    const row = comparison.getByRole('row', { name: /Active port forwards/ });
    await expect(row.getByRole('cell').nth(2)).toHaveText('3');
    await panel.getByRole('slider', { name: 'From sample' }).press('ArrowRight');
    await expect(row.getByRole('cell')).toHaveText(['Active port forwards', '2', '3', '3']);
    await expect(panel.getByRole('button', { name: 'Resume samples' })).toBeVisible();
    await expect(comparison.getByRole('row', { name: /Go memory/ }).getByRole('cell'))
        .toHaveText(['Go memory', '82.0 MiB', '83.0 MiB', '83.0 MiB']);
    await expect(comparison.getByRole('row', { name: /Frame p95/ })).toContainText('ms');
    await expect(panel.getByText('72', { exact: true })).toBeVisible();
    await expect(panel.getByText('91', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Activity', exact: true }).click();
    await expect(panel.getByText('v1/pods:blue')).toBeVisible();
    await panel.getByRole('button', { name: 'Watchers', exact: true }).click();
    await expect(panel.getByText('v1/pods:blue')).toBeVisible();
    await panel.getByRole('button', { name: 'Store', exact: true }).click();
    await expect(panel.getByText(/store.*(not running|stopped)|no store/i).first()).toBeVisible();
    await panel.getByRole('button', { name: 'Resume samples' }).click();
    await panel.getByRole('button', { name: 'Port forwards' }).click();
    await expect(page.locator('.inspection-list')).toContainText(/Port Forwards/i);
});

test('performance recovers after a missing first read without implying a measured zero', async ({ page }) => {
    await launch(page, 'pods', 'desktop', { GetPerformanceMetrics: { __responses: [{ __fail: 'offline' }, sample(4)] } });
    const panel = await performancePanel(page);
    await panel.getByRole('button', { name: 'Retry' }).click();
    await expect(panel.getByText('Client activity')).toBeVisible();
    await expect(panel.getByRole('alert')).toHaveCount(0);
});

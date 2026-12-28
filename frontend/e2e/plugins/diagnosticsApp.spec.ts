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

test('debug capture shows the layer, session boundaries and exact masked export without changing the buffer', async ({ page }) => {
    await launch(page, 'pods', 'desktop', {
        GetPerformanceMetrics: sample(1), SaveDebugLogs: { __responses: [false, true] },
    });
    const panel = await performancePanel(page);
    await panel.getByRole('button', { name: 'Enable debug logs' }).click();
    const debug = page.locator('.debug-view');
    await expect(debug.getByRole('button', { name: 'Stop capture' })).toBeVisible();
    await page.evaluate(() => (window as any).emitFixture('debug:log', 'watcher', 'List failed', {
        namespace: 'blue', error: 'denied', password: 'never-export', headers: { Authorization: 'Bearer token-value' },
    }));
    await debug.getByRole('button', { name: 'Stop capture' }).click();
    await debug.getByRole('button', { name: 'Start capture' }).click();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('frontend-debug-log', {
        detail: { category: 'ui', message: 'Filtered rows', details: { level: 'INFO', rows: 11 } },
    })));
    await expect(debug.locator('.debug-boundary')).toHaveCount(2);
    await expect(debug.locator('.debug-origin').first()).toHaveText('FE');
    await debug.getByLabel('Severity').selectOption('Error');
    await debug.getByLabel('Subsystem').selectOption('watcher');
    await debug.getByLabel('Layer').selectOption('be');
    await debug.getByLabel('Search debug logs').fill('blue');
    await debug.getByRole('button', { name: /List failed/ }).click();
    await expect(debug.locator('.debug-details')).toContainText('"namespace": "blue"');
    await debug.getByText('Start here').click();
    await debug.getByText('End here').click();
    await expect(debug.getByLabel('From (local)')).not.toHaveValue('');
    await debug.getByRole('button', { name: 'Review export' }).click();
    const preview = page.getByRole('dialog', { name: 'Review debug export' });
    const json = preview.getByLabel('Exact JSON preview');
    const masked = await json.inputValue();
    expect(JSON.parse(masked)).toHaveLength(1);
    expect(masked).toContain('[masked]');
    expect(masked).not.toMatch(/token-value|never-export|Filtered rows/);
    await page.evaluate(() => (window as any).emitFixture('debug:log', 'watcher', 'List failed again', { error: 'another' }));
    await preview.getByText('Include unmasked data').click();
    await expect(json).toHaveValue(/never-export/);
    await preview.getByLabel('Export scope').selectOption('buffer');
    await expect(json).toHaveValue(/Filtered rows/);
    await expect(json).not.toHaveValue(/never-export|failed again/);
    await preview.getByLabel('Export scope').selectOption('matching');
    await preview.getByText('Save JSON').click();
    await expect(preview.getByRole('status')).toHaveText('Save canceled');
    await preview.getByText('Save JSON').click();
    await expect(preview.getByRole('status')).toHaveText('Saved JSON');
    expect(await page.evaluate(() => (window as any).fixtureCalls.SaveDebugLogs[1][0])).toEqual(masked);
    await preview.getByText('Close').click();
    await debug.getByRole('button', { name: 'Reset filters' }).click();
    await expect(debug.getByText('Paused')).toBeVisible();
    await expect(debug.getByText('List failed again')).toHaveCount(0);
    await debug.getByRole('button', { name: /Resume/ }).click();
    await expect(debug.getByText('List failed again')).toBeVisible();
    await debug.getByRole('button', { name: 'Clear buffer' }).click();
    await debug.getByText('Clear all logs').click();
    await expect(debug.locator('.debug-entry')).toHaveCount(0);
});

test('scrolling back in a debug capture freezes the visible events', async ({ page }) => {
    await launch(page, 'pods', 'desktop', { GetPerformanceMetrics: sample(1) });
    await (await performancePanel(page)).getByRole('button', { name: 'Enable debug logs' }).click();
    const debug = page.locator('.debug-view');
    await expect(debug.getByRole('button', { name: 'Stop capture' })).toBeVisible();
    await page.evaluate(() => {
        for (let i = 0; i < 170; i++) (window as any).emitFixture('debug:log', 'ui', 'Item ' + i);
    });
    await debug.getByText('Item 169', { exact: true }).waitFor();
    await debug.getByRole('region').evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(debug.getByText('Paused')).toBeVisible();
    await debug.getByRole('button', { name: /older entries/ }).click();
    await expect(debug.getByText('Item 0', { exact: true })).toBeVisible();
});

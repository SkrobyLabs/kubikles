import { expect, test, type Page } from '@playwright/test';
import { launch } from './bridge';

const meta = (name: string, namespace = 'default') => ({ name, namespace, uid: name + '-uid', resourceVersion: '12', creationTimestamp: '2026-05-01T00:00:00Z' });
const clickRow = async (page: Page, name: string) => {
    await page.locator('.inspection-list tbody tr').filter({ hasText: name }).first().click();
};

test('timeline marks a restart and shows denied sources separately', async ({ page }) => {
    const timestamp = new Date(Date.now() - 10000).toISOString();
    const identity = { name: 'example-pod', kind: 'Pod', namespace: 'default', resourceRef: 'Pod/example-pod', container: 'api' };
    await launch(page, 'pods', 'desktop', { GetFlowTimeline: [
        { ...identity, timestamp, entryType: 'restart', severity: 'warning', message: 'Last termination · OOMKilled' },
        { ...identity, entryType: 'gap', source: 'Logs', message: 'Logs denied' },
    ] });
    await page.getByText('example-pod', { exact: true }).first().click();
    await page.getByRole('button', { name: 'Flow Timeline', exact: true }).click();
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(page.getByText('Logs denied')).toBeVisible();
    await page.getByRole('button', { name: /Restarts · 1 ·/ }).click();
    await expect(page.locator('.timeline-entry[aria-current=true]')).toContainText('OOMKilled');
    await expect(page.locator('.evidence-time')).toContainText(timestamp.slice(11, 19));
});

test('merged logs follow together and keep coverage separate from log messages', async ({ page }) => {
    const line = { namespace: 'default', podName: 'web', container: 'api', message: 'ready', timestamp: new Date().toISOString() };
    const gap = { ...line, podName: 'other', sourceState: 'denied', message: 'Could not open log stream' };
    const next = { ...line, message: 'new request' };
    await launch(page, 'multi-log-viewer', 'desktop', { GetMultiPodLogs: { __responses: [[line, gap], [line, next, gap]] } });
    await page.getByRole('button', { name: /Label/ }).click();
    await page.getByPlaceholder('app=nginx').fill('app=example');
    await page.getByRole('button', { name: 'Fetch Logs' }).click();
    await expect(page.locator('.log-line')).toContainText('default/web');
    await expect(page.locator('.diagnostic-notices')).toContainText('denied');
    await page.getByRole('button', { name: /Follow · 3s/ }).click();
    await expect(page.locator('.log-line')).toHaveCount(2);
    await page.getByRole('button', { name: 'Pause all' }).click();
    await page.getByPlaceholder('Filter...').last().fill('new request');
    await expect(page.locator('.log-line')).toHaveCount(1);
    await expect(page.locator('.diagnostic-notices')).toContainText('other');
});

import { expect, test, type Page } from '@playwright/test';
import { launch } from './bridge';

const desktop = {
    GetVersionInfo: { version: '0.8.3', commit: '7d35c2c' },
    GetCrashLogPath: '/Users/demo/Library/Application Support/Kubikles/crash.log',
    GetIssueRulesDir: '/Users/demo/Library/Application Support/Kubikles/rules',
    ListContexts: ['example', 'other-cluster'],
};

async function openSettings(page: Page, name = 'App') {
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    await dialog.locator('nav').getByText(name, { exact: true }).click();
    return dialog;
}

test('settings previews startup, native paths and the complete reset before applying it', async ({ page }) => {
    await launch(page, 'pods', 'desktop', { ...desktop, OpenCrashLogDir: { __responses: [null] } });
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', { value: {
            writeText: async (value: string) => { (window as any).pathCopied = value; },
        } });
    });
    const dialog = await openSettings(page);
    await expect(dialog.getByText(/0.8.3 · 7d35c2c/)).toBeVisible();
    const crash = dialog.getByRole('group', { name: 'Crash Log Location' });
    await crash.getByText('Copy path').click();
    await expect(crash.getByRole('status')).toHaveText('Path copied');
    expect(await page.evaluate(() => (window as any).pathCopied)).toBe('"' + desktop.GetCrashLogPath + '"');
    await crash.getByText('Open folder').click();
    expect(await page.evaluate(() => (window as any).fixtureCalls.OpenCrashLogDir)).toHaveLength(1);
    await dialog.getByLabel('On startup', { exact: true }).selectOption('tabs');
    await dialog.getByRole('switch', { name: 'Include pinned inspectors' }).check();
    await expect(dialog.getByText('2 overrides')).toBeVisible();
    await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
    const reset = page.getByRole('dialog', { name: 'Reset to defaults' });
    await expect(reset).toContainText('app.startup');
    await expect(reset).toContainText('app.restorePins');
    await page.keyboard.press('Escape');
    await expect(reset).toHaveCount(0);
    await expect(dialog.getByLabel('On startup', { exact: true })).toHaveValue('tabs');
    await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
    await reset.getByText('Reset all settings').click();
    await expect(dialog.getByLabel('On startup', { exact: true })).toHaveValue('last');
    await expect(dialog.getByText('0 overrides')).toBeVisible();
    await page.keyboard.press('Control+f');
    const search = dialog.getByRole('textbox', { name: 'Search settings' });
    await expect(search).toBeFocused();
    await search.fill('kubernetes.apiTimeoutMs');
    await expect(dialog.getByRole('spinbutton', { name: 'API Timeout' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(search).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
});

test('context picker waits for a choice and recovers from an unavailable context', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('kubikles_settings', JSON.stringify({ app: { startup: 'pick' } })));
    await launch(page, 'pods', 'desktop', {
        ...desktop, SwitchContext: { __responses: [{ __fail: 'unavailable' }, null] },
        ListNamespacesForContext: { __responses: [[]] },
    });
    const choose = page.getByRole('button', { name: /other-cluster/ });
    await expect(choose).toBeVisible();
    expect(await page.evaluate(() => (window as any).fixtureCalls?.ListNamespacesForContext)).toBeUndefined();
    await choose.click();
    await expect(page.getByRole('alert')).toContainText('Unable to open');
    await choose.click();
    await expect(page.getByRole('tablist', { name: 'Context tabs' })).toContainText('other-cluster');
});

test('restores inactive tabs and named pins without loading inactive clusters or reopening live actions', async ({ page }) => {
    await launch(page, 'pods', 'desktop', { ...desktop, SwitchContext: { __responses: [null] } });
    await page.locator('.inspection-list tbody tr').first().click();
    await page.getByRole('button', { name: 'Pin tab', exact: true }).click();
    const dialog = await openSettings(page);
    await dialog.getByLabel('On startup', { exact: true }).selectOption('tabs');
    await dialog.getByRole('switch', { name: 'Include pinned inspectors' }).check();
    await expect(dialog.locator('.preference-preview')).toContainText('example-pod');
    const pins = await page.evaluate(() => JSON.parse(localStorage.getItem('kubikles.workspace.pins')!));
    expect(pins[0]).toMatchObject({ context: 'example', kind: 'Pod', name: 'example-pod', namespace: 'default' });
    expect(pins[0]).not.toHaveProperty('content');
    await page.evaluate(() => {
        localStorage.setItem('kubikles.workspace.contextTabs', JSON.stringify([
            { context: 'example', view: 'pods' }, { context: 'other-cluster', view: 'nodes' }, { context: 'removed', view: 'jobs' },
        ]));
    });
    await page.reload();
    await expect(page.getByRole('tablist', { name: 'Context tabs' }).getByRole('tab')).toHaveCount(2);
    expect(await page.evaluate(() => (window as any).fixtureCalls?.SwitchContext)).toBeUndefined();
    const restored = await openSettings(page);
    await expect(restored.locator('.preference-preview')).toContainText('other-cluster');
    await expect(restored.locator('.preference-preview')).toContainText('Nodes');
    await expect(restored.locator('.preference-preview')).toContainText('example-pod');
    await expect(restored.locator('.preference-preview')).not.toContainText('removed');
    await restored.getByRole('button', { name: 'Close Settings' }).click();
    await page.getByRole('tablist', { name: 'Inspector tabs' }).getByRole('tab').first().click();
    await expect(page.getByText(/Saved reference · example/)).toBeVisible();
});

test('debug settings keep timed capture separate from the footer shortcut and container source markers', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-03-17T12:00:00Z') });
    await launch(page, 'pods', 'desktop', {
        SetDebugEnabledUntil: { __responses: [null] }, SetDebugEnabled: { __responses: [null] },
    });
    const dialog = await openSettings(page, 'Debug');
    const preview = dialog.locator('.preference-preview');
    await expect(preview).toContainText('Source markers off');
    await expect(preview).not.toContainText('demo-value');
    await dialog.getByRole('switch', { name: 'Show Log Source Markers' }).check();
    await expect(preview).toContainText('[BEFORE] Loaded configuration');
    await dialog.getByRole('switch', { name: 'Show Debug Icon' }).check();
    await dialog.getByRole('button', { name: 'Start timed capture' }).click();
    await expect(preview).toContainText('15 min left');
    const deadline = await page.evaluate(() => (window as any).fixtureCalls.SetDebugEnabledUntil[0][0]);
    expect(deadline).toBeGreaterThan(Date.parse('2026-03-17T12:14:00Z'));
    await page.clock.fastForward(6 * 60000);
    await expect(preview).toContainText('9 min left');
    await dialog.getByText('Open debug logs', { exact: true }).click();
    await expect(page.locator('.debug-status')).toContainText('Stops at');
    await page.clock.fastForward(10 * 60000);
    await expect(page.locator('.debug-status')).toContainText('Capture stopped');
    await expect(page.getByRole('button', { name: 'Open debug logs' })).toBeVisible();
    expect(await page.evaluate(() => (window as any).fixtureCalls.SetDebugEnabled.at(-1))).toEqual([false]);
    expect(await page.evaluate(() => localStorage.getItem('kubikles-debug-enabled'))).toBe('false');
});

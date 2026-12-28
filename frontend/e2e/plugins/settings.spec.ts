import { expect, test, type Locator, type Page } from '@playwright/test';
import { launch } from './bridge';
import { expectReachable, sizeWorkspace } from './rendering';

const desktop = {
    GetVersionInfo: { version: '7d35c2cd', commit: '7d35c2cd40a0b9ba922b4874244cbc6bbcf9852a', isDirty: true },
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
    await expect(dialog.locator('.preference-preview code')).toHaveText(desktop.GetVersionInfo.commit + ' (modified)');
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

test('log settings preview centers the search hit as wrapping, timestamps and context change', async ({ page }) => {
    await launch(page, 'pods');
    const dialog = await openSettings(page, 'Logs');
    const stream = dialog.getByRole('region', { name: 'Sample log results' });
    await expect(stream.locator('mark')).toHaveText('timeout');
    await dialog.getByRole('switch', { name: 'Line Wrap' }).uncheck();
    await dialog.getByRole('switch', { name: 'Show Timestamps' }).check();
    await expect(stream.getByText('12:08:30')).toBeAttached();
    const centered = () => stream.evaluate(list => {
        const rect = list.querySelector('mark')!.getBoundingClientRect();
        const bounds = list.getBoundingClientRect();
        return Math.abs((rect.left + rect.right) / 2 - (bounds.left + bounds.right) / 2);
    });
    await expect.poll(centered).toBeLessThan(10);
    await dialog.getByRole('spinbutton', { name: 'Live line limit' }).fill('22000');
    await expect(dialog.getByText(/22,000 lines per live stream/)).toBeVisible();
    await dialog.getByRole('spinbutton', { name: 'Context Lines Before' }).fill('4');
    await expect(stream.locator('time')).toHaveCount(10);
    await dialog.getByRole('switch', { name: 'Use Regex' }).check();
    await dialog.getByLabel('Search sample logs').fill('dur[a-z]+');
    await dialog.getByLabel('Search sample logs').press('Enter');
    await expect(stream.locator('mark')).toHaveText('duration');
    await dialog.getByRole('switch', { name: 'Line Wrap' }).check();
    await expect(stream.locator('mark')).toBeInViewport();
    await dialog.getByRole('button', { name: 'Reset Live line limit' }).click();
    await expect(dialog.getByRole('spinbutton', { name: 'Live line limit' })).toHaveValue('50000');
});

test('performance settings distinguish requested lists from backend support, time batching and explain reconnection', async ({ page }) => {
    await launch(page, 'pods', 'desktop', {
        GetPerformanceMetrics: { __responses: [
            { timestamp: Date.now(), watchers: { active: 43 } },
            { timestamp: Date.now(), watchers: { active: 29 } },
        ] },
    });
    const dialog = await openSettings(page, 'Performance');
    const preview = dialog.locator('.preference-preview');
    await expect(preview).toContainText('Active watches43');
    await expect(preview).toContainText('Requested, unavailable on this backend');
    await expect(preview).toContainText('40 / min');
    await dialog.getByRole('spinbutton', { name: 'Poll Interval', exact: true }).fill('500');
    await expect(preview).toContainText('120 / min');
    await dialog.getByRole('spinbutton', { name: 'Event Coalescer' }).fill('20');
    await expect(preview).toContainText('50 / s');
    await dialog.getByRole('button', { name: 'Reset Event Coalescer' }).click();
    await expect(preview).toContainText('62.5 / s');
    await dialog.getByRole('switch', { name: 'Force HTTP/1.1' }).check();
    await dialog.getByRole('button', { name: 'Increase Additional Connections' }).click();
    await expect(preview).toContainText('Force HTTP/1.1 · 1 extra');
    await preview.getByRole('button', { name: 'Refresh sample' }).click();
    await expect(preview).toContainText('Active watches29');
    await preview.getByText('Open performance panel').click();
    await expect(page.locator('.app-performance')).toBeVisible();
    await page.locator('.app-performance').getByText('Tuning').click();
    await expect(dialog.getByRole('spinbutton', { name: 'Poll Interval' })).toHaveValue('500');
});

const dark = { id: 'default-dark', name: 'Default Dark', type: 'dark', colors: {} };
const light = {
    id: 'default-light', name: 'Default Light', type: 'light',
    colors: { primary: '#3554bf', background: '#f6f8fc', surface: '#ffffff', surfaceLight: '#eef2f9',
        text: '#182137', textMuted: '#526178', border: '#d8deea', success: '#146a57', warning: '#885315', error: '#b63535' },
};

test('appearance defaults to compact rows and applies standard rows, both fonts, installed themes and keyboard zoom', async ({ page }) => {
    await launch(page, 'pods', 'desktop', { GetCurrentTheme: dark, GetThemes: [dark, light], SetTheme: { __responses: [null] } });
    const row = page.locator('.resource-body tr[data-index] td').first();
    await expect(row).toBeVisible();
    const oldHeight = await row.evaluate(el => el.clientHeight);
    const dialog = await openSettings(page, 'Appearance');
    const compact = dialog.getByRole('switch', { name: 'Compact rows' });
    await expect(compact).toBeChecked();
    await compact.uncheck();
    await expect.poll(() => row.evaluate(el => el.clientHeight)).toBeGreaterThan(oldHeight);
    const preview = dialog.locator('.preference-preview');
    await preview.getByText('Unknown').click();
    await expect(preview.getByRole('button', { name: /Unknown/ })).toHaveAttribute('aria-pressed', 'true');
    await dialog.getByLabel('Theme', { exact: true }).selectOption('default-light');
    expect(await page.evaluate(() => (window as any).fixtureCalls.SetTheme[0][0])).toEqual('default-light');
    await page.evaluate(theme => (window as any).emitFixture('theme:changed', theme), light);
    await expect(preview).toContainText('Default Light');
    for (const header of ['.workspace-brand', '.context-strip']) {
        await expect(page.locator(header)).toHaveCSS('background-color', 'rgb(255, 255, 255)');
        await expect(page.locator(header)).toHaveCSS('color', 'rgb(24, 33, 55)');
    }
    await expect(page.locator('.context-tab[aria-selected="true"]')).toHaveCSS('box-shadow', /rgb\(53, 84, 191\)/);
    await dialog.getByLabel('UI Font', { exact: true }).selectOption('system');
    await dialog.getByLabel('Monospace Font', { exact: true }).selectOption('menlo');
    await expect(preview.locator('.preference-terminal')).toHaveCSS('font-family', /Menlo/);
    await dialog.getByRole('button', { name: 'Increase Zoom Level' }).click();
    await expect(preview).toContainText('105%');
    await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
    const reset = page.getByRole('dialog', { name: 'Reset to defaults' });
    await expect(reset.getByRole('row')).toHaveCount(6);
    await reset.getByText('Reset all settings').click();
    await page.evaluate(theme => (window as any).emitFixture('theme:changed', theme), dark);
    await expect(dialog.getByText('0 overrides')).toBeVisible();
    for (const header of ['.workspace-brand', '.context-strip']) {
        await expect(page.locator(header)).toHaveCSS('background-color', 'rgb(16, 24, 38)');
    }
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kubikles-fonts')!))).toEqual({ ui: 'inter', mono: 'jetbrains' });
    await expect.poll(() => row.evaluate(el => el.clientHeight)).toBe(oldHeight);
});

test('settings keep essential controls on screen at both zoom limits', async ({ page }) => {
    await page.setViewportSize({ width: 1260, height: 730 });
    await launch(page, 'pods');
    const dialog = await openSettings(page, 'Appearance');
    const zoom = dialog.getByLabel('Zoom Level', { exact: true });
    for (const value of [2, 0.5, 1]) {
        await zoom.fill(String(value));
        await zoom.press('Enter');
        await expect(dialog.locator('.preference-preview')).toContainText(String(value * 100) + '%');
        await expect(dialog.getByRole('button', { name: 'Close Settings' })).toBeInViewport();
        expect(await dialog.evaluate(el => {
            const box = el.getBoundingClientRect();
            return box.width <= innerWidth + 1 && box.height <= innerHeight + 1 && el.scrollWidth <= el.clientWidth + 1;
        })).toBeTruthy();
    }
});

test('sidebar keyboard moves, hiding and filtered restore keep the alias in navigation and commands', async ({ page }) => {
    await launch(page, 'pods');
    const panel = await openSettings(page, 'Sidebar');
    const button = (name: string) => panel.getByRole('button', { name, exact: true });
    const toggle = (name: string) => panel.getByRole('switch', { name: 'Show ' + name, exact: true });
    await expect(toggle('Custom Resources')).toHaveCount(0);
    await expect(button('Remove Custom Resources')).toHaveCount(0);
    await button('Move Cluster').press('Alt+ArrowUp');
    await expect(panel.locator('.arrange-hidden [role=status]')).toContainText('Cluster moved to group 1');
    await button('Move Pods').press('Alt+ArrowDown');
    await expect(panel.locator('.arrange-hidden [role=status]')).toContainText('Workloads, position 2');
    await expect(button('Move Pods')).toBeFocused();
    await panel.getByLabel('New group name').fill('On call');
    await button('Add group').click();
    await button('Rename Pods').click();
    await panel.getByLabel('Name for Pods').fill('Running units');
    await panel.getByLabel('Name for Pods').press('Enter');
    await panel.getByLabel('Group for Running units').selectOption({ label: 'On call' });
    await expect(panel.locator('.arrange-group').first()).toContainText('Running units');
    await toggle('On call').click();
    await toggle('Nodes').click();
    const link = page.locator('#workspace-navigation').getByText('Running units', { exact: true });
    await expect(link).toHaveCount(0);
    await panel.getByLabel('Search hidden pages').fill('pods');
    await expect(button('Restore Nodes')).toHaveCount(0);
    await button('Restore Running units').click();
    await expect(toggle('Nodes')).not.toBeChecked();
    await expect(link).toBeVisible();
    await button('Close Settings').click();
    await page.keyboard.press('Control+Shift+p');
    const search = page.getByRole('combobox', { name: 'Search commands and resources' });
    await search.fill('running units');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toContainText('Running units');
    await search.press('Escape');
    await openSettings(page, 'Sidebar');
    await expect(button('Discard changes')).toBeDisabled();
    await button('Restore defaults').click();
    await expect(toggle('Nodes')).toBeChecked();
    await button('Discard changes').click();
    await expect(toggle('Nodes')).not.toBeChecked();
    await expect(panel.locator('.arrange-group').first()).toContainText('Running units');
    await button('Remove On call').click();
    await button('Remove group').click();
    await expect(button('Restore Pods')).toBeVisible();
    await button('Restore Pods').click();
    await expect(toggle('Pods')).toBeChecked();
});

test('sidebar drag commits only on drop and can be cancelled', async ({ page }) => {
    await launch(page, 'pods');
    const panel = await openSettings(page, 'Appearance');
    await panel.getByText('Edit sidebar', { exact: true }).click();
    const handle = (name: string) => panel.getByRole('button', { name: 'Move ' + name, exact: true });
    const group = panel.getByLabel('Group for Nodes', { exact: true });
    const start = await handle('Nodes').boundingBox();
    const end = await handle('Metrics').boundingBox();
    await page.mouse.move(start!.x + 8, start!.y + 8);
    await page.mouse.down();
    await page.mouse.move(end!.x + 8, end!.y + 8, { steps: 9 });
    await expect(panel.locator('.arrange-ghost')).toBeVisible();
    await expect(group).toHaveValue('cluster');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(panel).toBeVisible();
    await expect(group).toHaveValue('cluster');
    await expect(panel.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
    await page.mouse.move(start!.x + 8, start!.y + 8);
    await page.mouse.down();
    await page.mouse.move(end!.x + 8, end!.y + 8, { steps: 9 });
    await page.mouse.up();
    await expect(group).toHaveValue('metrics');
});

test('all settings finds dotted keys, follows controls and resets exactly one override', async ({ page }) => {
    await launch(page, 'pods');
    const dialog = await openSettings(page, 'Appearance');
    await dialog.getByRole('switch', { name: 'Compact rows' }).click();
    const all = dialog.getByRole('button', { name: 'All settings', exact: true });
    await all.click();
    const input = dialog.getByLabel('Search all settings');
    await input.fill('kubernetes.apiTimeoutMs');
    const table = dialog.getByRole('table', { name: 'All settings' });
    await expect(table.locator('tbody tr')).toHaveCount(1);
    await expect(table.locator('td').nth(1)).toHaveText('60000');
    await table.locator('.settings-row-link').click();
    const record = dialog.locator('[data-setting="kubernetes.apiTimeoutMs"]');
    await expect(record).toBeFocused();
    await record.getByRole('spinbutton').fill('70000');
    await all.click();
    await dialog.getByText('Overrides (2)').click();
    await expect(table.locator('tbody tr')).toHaveCount(2);
    await dialog.getByLabel('Settings section', { exact: true }).selectOption('kubernetes');
    await expect(table.locator('tbody tr')).toHaveCount(1);
    await expect(table.locator('td').nth(1)).toContainText('70000');
    await dialog.getByRole('button', { name: 'Reset kubernetes.apiTimeoutMs' }).click();
    await expect(input).toBeFocused();
    await dialog.getByLabel('Settings section', { exact: true }).selectOption('');
    await expect(table.locator('tbody tr')).toHaveCount(1);
    await expect(table.locator('tbody tr')).toContainText('ui.compactRows');
    await dialog.getByLabel('Edit ui.compactRows in JSON').click();
    await expect(dialog.getByRole('button', { name: 'Open Compact rows' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Open Compact rows' }).click();
    await expect(dialog.getByRole('switch', { name: 'Compact rows' })).not.toBeChecked();
});

async function settingsDraft(page: Page, extension: string, value?: string) {
    const path = '/kubikles/preferences.' + extension;
    await page.waitForFunction(path => (window as any).monaco?.editor.getModels().some((m: any) => m.uri.path === path), path);
    return page.evaluate(({ path, value }) => {
        const model = (window as any).monaco.editor.getModels().find((m: any) => m.uri.path === path);
        if (value !== undefined) model.setValue(value);
        return model.getValue() as string;
    }, { path, value });
}

test('settings converts one typed draft and saves the most recent editor text with the keyboard', async ({ page }) => {
    await launch(page, 'pods');
    const panel = await openSettings(page);
    const button = (name: string) => panel.getByRole('button', { name, exact: true });
    await button('Flat').click();
    const first = await settingsDraft(page, 'ini');
    expect(first).toContain('# ');
    expect(first).toContain('kubernetes.apiTimeoutMs = 60000');
    await settingsDraft(page, 'ini', first.replace('kubernetes.apiTimeoutMs = 60000', 'kubernetes.apiTimeoutMs = 70000')
        .replace('logs.lineWrap = true', 'logs.lineWrap = false'));
    const review = panel.getByRole('complementary', { name: 'Review changes' });
    await expect(review).toContainText('2 changes');
    await button('JSON').click();
    const json = JSON.parse(await settingsDraft(page, 'json'));
    expect(json.kubernetes.apiTimeoutMs).toBe(70000);
    expect(json.logs.lineWrap).toBe(false);
    json.kubernetes.apiTimeoutMs = 80000;
    json.ui.fonts.uiFont = 'system';
    json.ui.fonts.monoFont = 'menlo';
    await settingsDraft(page, 'json', JSON.stringify(json, null, 2));
    await expect(review).toContainText('80000');
    await button('Visual').click();
    const confirm = page.getByRole('dialog', { name: 'Unsaved settings' });
    await confirm.getByText('Keep editing').click();
    await page.keyboard.press('Control+s');
    await expect(button('Save settings')).toBeDisabled();
    await expect(review).toContainText('0 changes');
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kubikles_settings')!))).toMatchObject({
        kubernetes: { apiTimeoutMs: 80000 }, logs: { lineWrap: false },
    });
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kubikles-fonts')!))).toEqual({ ui: 'system', mono: 'menlo' });
});

test('settings shows line errors and protects a bad draft against switches, close and Escape', async ({ page }) => {
    await launch(page, 'pods');
    const panel = await openSettings(page);
    const button = (name: string) => panel.getByRole('button', { name, exact: true });
    await button('JSON').click();
    const first = await settingsDraft(page, 'json');
    const bad = '{\n  "kubernetes": {\n    "apiTimeoutMs": 50\n  }\n}';
    await settingsDraft(page, 'json', bad);
    await expect(panel.getByRole('alert')).toContainText('Line 3');
    await expect(panel.locator('.preference-error-glyph').first()).toBeVisible();
    await expect(button('Save settings')).toBeDisabled();
    await button('Flat').click();
    await expect(button('JSON')).toHaveAttribute('aria-pressed', 'true');
    await button('Close Settings').click();
    const confirm = page.getByRole('dialog', { name: 'Unsaved settings' });
    await expect(confirm.getByText('Save and continue')).toHaveCount(0);
    await confirm.getByText('Keep editing').click();
    expect(await settingsDraft(page, 'json')).toBe(bad);
    await page.keyboard.press('Escape');
    await confirm.getByText('Keep editing').click();
    await button('Discard').click();
    await confirm.getByText('Discard draft').click();
    await expect.poll(() => settingsDraft(page, 'json')).toBe(first);
    await settingsDraft(page, 'json', first.replace('"lineWrap": true', '"lineWrap": false'));
    await panel.getByRole('button', { name: 'Open in Visual' }).click();
    await confirm.getByText('Save and continue').click();
    await expect(panel.locator('[data-setting="logs.lineWrap"]')).toBeFocused();
    await expect(panel.locator('[data-setting="logs.lineWrap"]').getByRole('switch')).not.toBeChecked();
});

test('Kubernetes settings scope defaults and overrides to the named context and test only the active cluster', async ({ page }) => {
    await launch(page, 'pods', 'desktop', {
        ListContexts: ['example', 'other.eu-1'],
        TestConnection: { __responses: [null, { __fail: 'x509: certificate from https://ops:private@dev is invalid' }] },
        SetConnectionTestTimeouts: { __responses: [null] }, SetK8sAPITimeout: { __responses: [null] },
        SwitchContext: { __responses: [null] },
    });
    const panel = await openSettings(page, 'Kubernetes');
    const calls = (key: string) => page.evaluate(method => (window as any).fixtureCalls?.[method] || [], key);
    const compare = panel.getByLabel('Compare context');
    const api = panel.getByLabel('API Timeout', { exact: true });
    const test = panel.getByRole('button', { name: 'Test connection' });
    await api.fill('65000');
    await expect.poll(() => calls('SetK8sAPITimeout')).toContainEqual([65000]);
    await compare.selectOption('other.eu-1');
    await expect(test).toHaveCount(0);
    await panel.getByText('This context', { exact: true }).click();
    await api.fill('70000');
    const timeout = panel.getByLabel('Connection Test Timeout', { exact: true });
    await timeout.fill('17');
    await timeout.blur();
    await expect.poll(() => calls('SetConnectionTestTimeouts')).toContainEqual([5, { 'other.eu-1': 17 }]);
    expect(await calls('SetK8sAPITimeout')).not.toContainEqual([70000]);
    const matrix = panel.getByRole('table', { name: 'Effective connection settings' });
    await expect(matrix.getByText('Override', { exact: true })).toHaveCount(2);
    await compare.selectOption('example');
    await expect(api).toHaveValue('65000');
    await expect(matrix.getByText('Inherited')).toHaveCount(4);
    await timeout.fill('10');
    await test.click();
    await expect(panel.getByText(/API reachable/)).toBeVisible();
    expect(await calls('TestConnection')).toEqual([[10]]);
    await panel.getByRole('button', { name: 'Reset Connection Test Timeout' }).click();
    await test.click();
    await expect(panel.getByText(/TLS verification/)).toBeVisible();
    await expect(panel).not.toContainText('private');
    expect(await calls('TestConnection')).toEqual([[10], [5]]);
    expect(await calls('SwitchContext')).toHaveLength(0);
    await compare.selectOption('other.eu-1');
    await expect(api).toHaveValue('70000');
    await expect(timeout).toHaveValue('17');
    await panel.getByRole('button', { name: 'JSON', exact: true }).click();
    expect(JSON.parse(await settingsDraft(page, 'json')).kubernetes.contextOverrides).toEqual({
        'other.eu-1': { apiTimeoutMs: 70000, connectionTestTimeoutSeconds: 17 },
    });
});

test('Kubernetes settings review file precedence, preserve the session and find settings by path', async ({ page }) => {
    await launch(page, 'pods', 'desktop', {
        SetExtraKubeconfigPaths: { __responses: [null] },
        SelectKubeconfigFile: { __responses: ['/dev-A', '/dev-B'] },
    });
    const panel = await openSettings(page);
    await panel.getByLabel('Search settings').fill('kubernetes.metricsPollIntervalMs');
    await expect(panel.getByLabel('Metrics Poll Interval', { exact: true })).toBeVisible();
    await panel.getByLabel('Clear search').click();
    await panel.getByText('Additional kubeconfigs', { exact: false }).first().click();
    const calls = () => page.evaluate(() => (window as any).fixtureCalls.SetExtraKubeconfigPaths);
    const initial = await calls();
    const choose = panel.getByText('Choose kubeconfig');
    await choose.click();
    await expect(panel).toContainText('Switch away and back');
    await choose.click();
    await panel.getByLabel('Move up /dev-B').click();
    expect(await calls()).toEqual(initial);
    await panel.getByText('Apply file order').click();
    await expect.poll(calls).toContainEqual([['/dev-B', '/dev-A']]);
    await panel.getByLabel('Remove /dev-A').click();
    await panel.locator('.connection-files').getByText('Cancel').click();
    await expect(panel.getByLabel('Remove /dev-A')).toBeVisible();
    await panel.getByText('Metrics sources', { exact: true }).click();
    await expect(panel).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Metrics settings', exact: true })).toBeVisible();
});

const aiFixtures = {
    CheckAIProvider: { available: true, provider: 'Cloud A', status: 'Ready' },
    GetAIProviders: [
        { id: 'anthropic-api', vendor: 'claude', accessMode: 'api', name: 'Cloud A', available: true, status: 'Ready', endpoint: 'https://example.test/api' },
        { id: 'openai-api', vendor: 'openai', accessMode: 'api', name: 'Cloud B', available: true, status: 'Ready', endpoint: 'https://api.example.test/v1' },
        { id: 'anthropic-bedrock', vendor: 'claude', accessMode: 'bedrock', name: 'Bedrock', available: true, status: 'AWS profile' },
        { id: 'anthropic-vertex', vendor: 'claude', accessMode: 'vertex', name: 'Vertex', available: false, status: 'Missing project' },
        { id: 'gemini-cli', vendor: 'gemini', accessMode: 'cli', name: 'Local', available: true, status: 'CLI found', cliArgs: ['--approval-mode', 'plan'] },
    ],
    GetAIModels: [
        { value: 'anthropic-api/sonnet', label: 'Fixture model', provider: 'anthropic-api' },
        { value: 'openai-api/first', label: 'Model B', provider: 'openai-api' },
        { value: 'gemini-cli/g1', label: 'Local model', provider: 'gemini-cli' },
    ],
    StartAISession: { __responses: ['mock-session'] }, SendAIMessage: { __responses: [true] },
};

async function chooseProvider(panel: Locator, name: RegExp) {
    await panel.getByRole('combobox', { name: 'AI provider' }).click();
    await panel.getByRole('option', { name }).click();
}

test('provider picker distinguishes setup from selection and supports keyboard and pointer input', async ({ page }) => {
    await launch(page, 'pods', 'desktop', aiFixtures);
    const panel = await openSettings(page, 'AI');
    const picker = panel.getByRole('combobox', { name: 'AI provider' });
    const list = panel.getByRole('listbox', { name: 'Providers' });
    await expect(picker).toContainText('Claude · API key');
    await expect(picker.locator('[data-ready=true]')).toHaveCount(1);
    await picker.press('ArrowDown');
    await expect(list.getByRole('group')).toHaveCount(3);
    const ready = list.getByRole('option', { name: 'Claude · API key · Configured' });
    const setup = list.getByRole('option', { name: 'Claude · Vertex AI · Setup needed' });
    await expect(ready).toHaveAttribute('aria-selected', 'true');
    const colors = await list.locator('[data-ready]').evaluateAll(dots =>
        dots.map(el => getComputedStyle(el).backgroundColor));
    expect(new Set(colors).size).toBe(2);
    expect(colors).not.toContain('rgba(0, 0, 0, 0)');
    await picker.press('ArrowDown');
    await expect(setup).toHaveAttribute('data-highlighted', 'true');
    await picker.press('Escape');
    await expect(picker).toBeFocused();
    await expect(picker).toContainText('Claude · API key');
    await picker.press('Enter');
    await picker.press('End');
    await picker.press('Enter');
    await expect(picker).toContainText('Gemini · CLI');
    await expect(picker).toBeFocused();
    await picker.press('o');
    await picker.press('Enter');
    await expect(picker).toContainText('OpenAI · API key');
    await picker.press('c');
    await picker.press('Enter');
    await expect(picker).toContainText('Claude · API key');
    await page.setViewportSize({ width: 550, height: 540 });
    await chooseProvider(panel, /Claude · Vertex AI/);
    await expect(picker.locator('[data-ready=false]')).toHaveCount(1);
    await expect(panel.getByLabel('Google Cloud Project', { exact: true })).toBeVisible();
    await picker.click();
    await expect(list).toBeInViewport({ ratio: 0.95 });
    await panel.getByRole('button', { name: 'Refresh status' }).click();
    await expect(list).toHaveCount(0);
});

test('AI provider setup tests the selected endpoint and model before changing new chats', async ({ page }) => {
    await launch(page, 'pods', 'desktop', { ...aiFixtures,
        TestAIProvider: { __responses: [
            { provider: 'openai-api', available: false, status: 'Model catalog returned HTTP 403.' },
            { provider: 'openai-api', available: true, status: 'Catalog responded.' },
        ] },
    });
    const panel = await openSettings(page, 'AI');
    await expect(panel.getByText('Environment variable · managed externally')).toBeVisible();
    await expect(panel.getByText('Replace key')).toHaveCount(0);
    await chooseProvider(panel, /OpenAI · API key/);
    await expect(panel.getByText('https://api.example.test/v1')).toBeVisible();
    const apply = panel.getByText('Use as default for new chats');
    await expect(apply).toBeDisabled();
    await panel.getByText('Custom model', { exact: true }).click();
    await panel.getByLabel('Custom model identifier').fill('team/model-x');
    await panel.getByText('Use identifier').click();
    const test = panel.getByText('Test connection', { exact: true });
    await test.click();
    await expect(panel.getByText(/Model catalog returned/)).toBeVisible();
    await expect(apply).toBeDisabled();
    await test.click();
    await expect(panel.getByText('Catalog responded.')).toBeVisible();
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(panel.locator('[data-setting="ai.model"]')).toContainText('openai-api/team/model-x');
    expect(await page.evaluate(() => (window as any).fixtureCalls.TestAIProvider)).toEqual([
        ['openai-api','team/model-x'], ['openai-api','team/model-x'],
    ]);
    expect(await page.evaluate(() => (window as any).fixtureCalls.SendAIMessage)).toBeUndefined();
    await panel.getByText('Replace key').click();
    const key = panel.getByLabel('OpenAI API Key', { exact: true });
    await key.fill('simulated-value');
    await key.press('Escape');
    await expect(panel).toBeVisible();
    await panel.getByText('Replace key').click();
    await expect(key).toHaveValue('');
    await key.fill('simulated-value');
    await panel.getByText('Save key').click();
    await expect(panel.getByText('Catalog responded.')).toHaveCount(0);
    await panel.getByText('Clear key').click();
    await panel.getByText('Confirm removal').click();
    await expect(panel.getByText('No key saved')).toBeVisible();
    await chooseProvider(panel, /Gemini · CLI/);
    await panel.getByLabel('Approval mode').selectOption('plan');
    await panel.getByText('Managed CLI flags').click();
    await expect(panel.locator('details code')).toContainText('--approval-mode');
    await chooseProvider(panel, /Claude · Amazon Bedrock/);
    await expect(panel.getByLabel('Profile', { exact: true })).toBeVisible();
    await chooseProvider(panel, /Claude · Vertex AI/);
    await expect(panel.getByLabel('Google Cloud Project', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'JSON', exact: true }).click();
    const raw = await settingsDraft(page, 'json');
    expect(raw).not.toContain('simulated-value');
    expect(JSON.parse(raw).ai).toMatchObject({ model: 'openai-api/team/model-x', geminiApprovalMode: 'plan' });
});

test('AI provider restrictions narrow all desktop grants in the actual reviewed chat', async ({ page }) => {
    await launch(page, 'pods', 'desktop', aiFixtures);
    const panel = await openSettings(page, 'AI');
    await panel.getByLabel('Allow get_events for anthropic-api').uncheck();
    await panel.getByRole('checkbox', { name: /Run Command \(controlled shell\)/ }).check();
    await panel.getByRole('checkbox', { name: 'helm list', exact: true }).check();
    await panel.getByLabel('Allow run_command for anthropic-api').uncheck();
    await panel.getByLabel('External MCP tool').fill('mcp__fixture__read');
    await panel.getByText('Add tool', { exact: true }).click();
    await chooseProvider(panel, /OpenAI · API key/);
    await expect(panel.getByLabel('Allow get_events for openai-api')).toBeChecked();
    await panel.getByRole('button', { name: 'Close Settings' }).click();
    await page.getByRole('button', { name: 'AI Assistant', exact: true }).click();
    await page.getByLabel('Ask about Kubernetes').fill('What is the current view?');
    await page.locator('.ai-panel').getByRole('button', { name: 'Review' }).click();
    const review = page.getByRole('dialog', { name: 'Review prompt' });
    await review.getByRole('button', { name: 'Send' }).click();
    const [request] = await page.evaluate(() => (window as any).fixtureCalls.SendAIMessage);
    expect(request[4]).toContain('mcp__kubikles__get_resource_yaml');
    expect(request[4]).toContain('mcp__fixture__read');
    expect(request[4]).not.toContain('mcp__kubikles__get_events');
    expect(request[4]).not.toContain('mcp__kubikles__run_command');
    expect(request[5]).toEqual([]);
});

test('settings captures the first JSON edit while Monaco is still attaching the editor', async ({ page }) => {
    await launch(page, 'pods');
    const panel = await openSettings(page);
    await panel.getByRole('button', { name: 'Flat', exact: true }).click();
    await settingsDraft(page, 'ini');
    // Monaco exposes a new model before the React wrapper installs onChange.
    // Change the draft in this precise window, without waiting on timers.
    await page.evaluate(() => {
        const subscription = (window as any).monaco.editor.onDidCreateModel((model: any) => {
            if (model.uri.path !== '/kubikles/preferences.json') return;
            subscription.dispose();
            const data = JSON.parse(model.getValue());
            data.kubernetes.apiTimeoutMs = 81234;
            model.setValue(JSON.stringify(data, null, 2));
        });
    });
    await panel.getByRole('button', { name: 'JSON', exact: true }).click();
    expect(JSON.parse(await settingsDraft(page, 'json')).kubernetes.apiTimeoutMs).toBe(81234);
    await expect(panel.getByRole('complementary', { name: 'Review changes' })).toContainText('81234');
    await page.keyboard.press('Control+s');
    await expect(panel.getByRole('button', { name: 'Save settings' })).toBeDisabled();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kubikles_settings')!))).toMatchObject({
        kubernetes: { apiTimeoutMs: 81234 },
    });
});

test('CPU and memory appearance persists overrides and resets to bars with usage below', async ({ page }) => {
    const node = { metadata: { name: 'worker', uid: 'worker-uid' }, status: { conditions: [{ type: 'Ready', status: 'True' }] } };
    const reading = {
        name: 'worker', cpuUsage: 721, cpuCapacity: 3800, cpuRequested: 3100, cpuCommitted: 3270,
        memoryUsage: 2_540_000_000, memCapacity: 3_750_000_000, memRequested: 2_810_000_000, memCommitted: 3_000_000_000,
        podCount: 4, podCapacity: 60,
    };
    await launch(page, 'nodes', 'desktop', { ListNodes: [node], GetCurrentTheme: dark, GetThemes: [dark, light],
        GetLiveNodeMetrics: { available: true, source: 'k8s', sourceLabel: 'Kubernetes Metrics API', metrics: [reading] } });
    const meters = page.locator('.resource-body .resource-meter');
    const cpu = meters.first();
    const memory = meters.last();
    await expect(meters.locator('small')).toHaveText(['721m', '2.54GB']);
    await expect(meters.locator(':scope > span')).toHaveText(['19%', '68%']);
    const dialog = await openSettings(page, 'Appearance');
    const select = dialog.getByLabel('CPU and memory display', { exact: true });
    const sample = dialog.getByRole('group', { name: 'Sample resource usage' });
    await expect(select).toHaveValue('bar-value');
    await expect(sample.locator('.resource-meter small')).toHaveText(['721m', '2.54GB']);
    await select.selectOption('value');
    await expect(sample.locator('.resource-meter')).toHaveText(['721m', '2.54GB']);
    await sample.locator('[data-kind=memory]').hover();
    const previewTip = dialog.getByRole('tooltip');
    await expect(previewTip).toContainText('Memory');
    await expect(previewTip).toContainText('2.54 GB');
    await expect(previewTip).toBeInViewport({ ratio: 0.99 });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    await expect(previewTip).toHaveCount(0);
    await expect(meters).toHaveText(['721m', '2.54GB']);
    await expect(meters.locator('.resource-meter-track')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close Settings' }).click();
    await cpu.hover();
    const tip = page.getByRole('tooltip').filter({ hasText: 'Committed' });
    await expect(tip).toContainText('Kubernetes Metrics API');
    await expect(tip).toContainText('3.8 cores');
    await expect(tip).toContainText('86%');
    await page.reload();
    await expect(cpu).toHaveText('721m');
    await openSettings(page, 'Appearance');
    await select.selectOption('bar');
    await expect(meters.locator('.resource-meter-track')).toHaveCount(2);
    await expect(meters).toHaveText(['19%', '68%']);
    await page.reload();
    await expect(meters).toHaveText(['19%', '68%']);
    await openSettings(page, 'Appearance');
    await dialog.getByRole('button', { name: 'Reset CPU and memory display' }).click();
    await expect(select).toHaveValue('bar-value');
    await expect(meters.locator('small')).toHaveText(['721m', '2.54GB']);
    await expect(meters.locator(':scope > span')).toHaveText(['19%', '68%']);
    await dialog.getByRole('button', { name: 'Close Settings' }).click();
    await page.locator('.resource-body tr[data-index]').first().press('Enter');
    for (const meter of [cpu, memory]) {
        await expect.poll(() => meter.evaluate(el => {
            const track = el.querySelector('.resource-meter-track')!.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(el.querySelector('small')!);
            const label = range.getBoundingClientRect();
            return label.top >= track.bottom && Math.abs(label.left + label.width / 2 - track.left - track.width / 2) < 1;
        })).toBe(true);
    }
});

test('an explicit standard row preference survives reload and resets to compact', async ({ page }) => {
    await launch(page, 'pods');
    const table = page.locator('.resource-body');
    await expect(table).toHaveAttribute('data-compact', 'true');
    const dialog = await openSettings(page, 'Appearance');
    await dialog.getByRole('switch', { name: 'Compact rows' }).uncheck();
    await expect(table).not.toHaveAttribute('data-compact');
    await page.reload();
    await expect(page.locator('.resource-body tr[data-index]').first()).toBeVisible();
    await expect(table).not.toHaveAttribute('data-compact');
    await openSettings(page, 'Appearance');
    await dialog.getByRole('button', { name: 'Reset Compact rows' }).click();
    await expect(table).toHaveAttribute('data-compact', 'true');
});

test('zoomed Settings keeps the current tab visible and its provider picker inside the dialog', async ({ page }) => {
    await launch(page, 'pods', 'desktop', aiFixtures);
    const dialog = await openSettings(page, 'AI');
    const active = dialog.locator('nav [aria-current=page]');
    const picker = dialog.getByRole('combobox', { name: 'AI provider' });
    const list = dialog.getByRole('listbox', { name: 'Providers' });
    await sizeWorkspace(page, 800, 535, 1.25);
    await expectReachable(active);
    const search = dialog.getByRole('textbox', { name: 'Search settings' });
    await expectReachable(search);
    await expect(search).toHaveCSS('border-top-width', '0px');
    await picker.click();
    for (const [w, h, zoom] of [[910, 560, 1.25], [1100, 635, 2], [900, 520, 0.8]]) {
        await sizeWorkspace(page, w, h, zoom);
        await expectReachable(list);
        await expectReachable(picker);
        await picker.press('End');
        await expectReachable(list.getByRole('option').last());
        await picker.press('Home');
        await expectReachable(list.getByRole('option').first());
    }
    await picker.press('Escape');
    await expect(list).toBeHidden();
    await expect(picker).toBeFocused();

    // Scrolling the options must not close the picker. Scrolling the whole
    // preference pane past the button must not leave an orphaned popup.
    await sizeWorkspace(page, 910, 560, 1.25);
    await picker.click();
    await expectReachable(list);
    const pane = dialog.locator('.preference-content');
    await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(picker).not.toBeInViewport();
    await expect(list).toBeHidden();
    await expect(picker).toHaveAttribute('aria-expanded', 'false');
});

test('zoomed assistant leaves its model menu, message input and close action reachable', async ({ page }) => {
    const models = Array.from({ length: 16 }, (_, i) => ({
        value: 'anthropic-api/model-' + i, label: 'Fixture ' + i, provider: 'anthropic-api',
    }));
    await launch(page, 'pods', 'desktop', { ...aiFixtures, GetAIModels: [...models, ...aiFixtures.GetAIModels] });
    await page.getByRole('button', { name: 'AI Assistant', exact: true }).click();
    const panel = page.locator('.ai-panel');
    await expect(panel).toContainText('What are you investigating?');
    await sizeWorkspace(page, 870, 520, 1.5);
    const trigger = panel.getByTitle('Provider and model of this chat');
    await expectReachable(panel.getByTitle('Close', { exact: true }));
    await expectReachable(panel.getByLabel('Ask about Kubernetes'));
    await trigger.click();
    const menu = panel.getByRole('listbox');
    await expectReachable(menu);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    const history = panel.getByTitle('Chat history');
    await history.click();
    await expectReachable(panel.getByText('Recent conversations'));
    await page.keyboard.press('Escape');
    await expect(history).toBeFocused();
    await panel.getByTitle('Close', { exact: true }).click();
    await expectReachable(page.locator('.resource-query input'));
});

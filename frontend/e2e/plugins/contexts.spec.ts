import { expect, test, type Page } from '@playwright/test';
import { launch, nextControl } from './bridge';

const meta = (name: string, namespace = 'default') => ({ name, namespace, uid: name + '-uid', resourceVersion: '12', creationTimestamp: '2026-05-01T00:00:00Z' });
const clickRow = async (page: Page, name: string) => {
    await page.locator('.inspection-list tbody tr').filter({ hasText: name }).first().click();
};

const identity = { name: 'example', cluster: 'alpha', authInfo: 'ops', namespace: 'default', isActive: true, server: 'https://alpha.example' };
const other = { name: 'backup', cluster: 'beta', authInfo: 'on-call', namespace: 'inbox', isActive: false, server: 'https://beta.example' };
const connections = {
    ListContexts: ['example','backup'],
    GetContextDetails: [identity, other],
    GetFullContextDetail: { ...other, clusterDetail: { server: other.server }, authDetail: { token: 'never-show-this', username: 'dev' } },
    TestContextDraft: { __responses: [
        { state: 'passed', stage: 'API reached', message: 'The current identity can read /api' },
        { state: 'failed', stage: 'TLS', message: 'Certificate verification failed' },
    ] },
};

test('contexts preview identity, pin scope and test a draft without changing workspace', async ({ page }) => {
    await launch(page, 'pods', 'desktop', connections);
    await page.getByTitle('Manage contexts').click();
    const picker = page.getByRole('dialog', { name: 'Contexts and pinned tabs' });
    await expect(picker.getByRole('button', { name: 'Remove', exact: true })).toBeDisabled();
    await picker.getByLabel('Search contexts').fill('on-call');
    await expect(picker.locator('dd')).toContainText(['beta','https://beta.example','on-call','inbox']);
    await picker.getByRole('button', { name: 'Test connection' }).click();
    await expect(picker.getByText(/API reached/)).toBeVisible();
    await picker.getByRole('button', { name: 'Edit connection' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit connection' });
    await edit.getByRole('button', { name: 'Cluster', exact: true }).click();
    await edit.getByLabel('Server URL').fill('https://draft.example');
    const table = edit.getByRole('table', { name: 'Connection changes' });
    await expect(table).toContainText('https://beta.example');
    await expect(table).toContainText('https://draft.example');
    await edit.getByRole('button', { name: 'Test draft' }).click();
    await expect(edit.getByText(/Certificate verification failed/)).toBeVisible();
    await edit.getByRole('button', { name: 'Auth', exact: true }).click();
    await expect(edit.getByLabel('Bearer Token')).toHaveAttribute('type', 'password');
    await edit.getByLabel('Bearer Token').fill('updated-value');
    await expect(table).toContainText('Masked');
    await expect(table).not.toContainText('updated-value');
    await expect(edit.getByText(/Certificate verification failed/)).toHaveCount(0);
    await edit.getByRole('button', { name: 'Back to contexts' }).click();
    await edit.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(picker.getByRole('button', { name: 'Open in new tab' })).toBeVisible();
    expect(await page.evaluate(() => (window as any).fixtureCalls.TestContextDraft)).toEqual([['backup',{}],['backup',{server:'https://draft.example'}]]);
    await page.keyboard.press('Escape');
    await expect(page.locator('.context-tab[aria-selected=true]')).toContainText('example');
});

test('offline snapshots are inert until a retry reloads the resource list', async ({ page }) => {
    await launch(page, 'pods');
    await clickRow(page, 'example-pod');
    await expect(page.locator('.object-heading')).toContainText('example-pod');
    await page.evaluate(() => (window as any).emitFixture('watcher-error', {
        resourceType: 'pods', context: 'example', error: 'getting credentials: executable aws not found token=fixture-value',
    }));
    const frozen = page.getByRole('table', { name: 'Last loaded identities' });
    await expect(frozen).toContainText('example-pod');
    await expect(frozen.locator('button')).toHaveCount(0);
    await page.getByText('Show raw error').click();
    await expect(page.getByText(/fixture-value/)).toHaveCount(0);
    await page.evaluate(() => (window as any).emitFixture('watcher-status', {
        resourceType: 'services', context: 'example', status: 'connected',
    }));
    await expect(frozen).toBeVisible();
    await page.getByRole('button', { name: 'Retry Connection' }).click();
    await expect(page.locator('.inspection-list tbody')).toContainText('example-pod');
    await expect(page.getByText('Reopen example-pod')).toBeVisible();
    await clickRow(page, 'example-pod');
    await expect(page.locator('.object-heading')).toContainText('example-pod');
});

test('palette previews selected object commands without moving keyboard focus', async ({ page }) => {
    await launch(page, 'pods');
    await clickRow(page, 'example-pod');
    await page.keyboard.press('Control+Shift+p');
    const input = page.getByRole('combobox', { name: 'Search commands and resources' });
    const modal = page.getByRole('dialog', { name: 'Command palette' });
    await expect(input).toBeFocused();
    await expect(modal.locator('aside')).toContainText('example / default / Pod / example-pod');
    await input.press('ArrowDown');
    await expect(input).toHaveAttribute('aria-activedescendant','command-1');
    await expect(input).toBeFocused();
    await input.fill('analyze flow');
    await input.press('Enter');
    await expect(page.getByRole('button', { name: 'Analyze', exact: true })).toBeEnabled();
});

test('pod inbox groups repeats, retains readiness and marks the observation on Enter', async ({ page }) => {
    const row = (n: number, ready = false) => ({
        metadata: { ...meta('api'), resourceVersion: String(20 + n + Number(ready)) },
        spec: { containers: [{ name: 'server' }] },
        status: { phase: 'Running', conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }],
            containerStatuses: [{ name: 'server', ready, restartCount: n }] },
    });
    await launch(page, 'pods', 'desktop', { ListPods: [row(0)], GetPodYaml: JSON.stringify(row(2, true)),
        GetLinkContexts: [{ name: 'example', current: true }], GetResourceObject: row(2, true) });
    await expect(page.locator('.inspection-list tbody')).toContainText('api');
    await page.getByTitle(/Enable pod notifications/).click();
    for (const next of [row(1), row(2), row(2, true)]) {
        await page.evaluate(pod => { (window as any).kubikles.app.ListPods = () => [pod]; }, next);
        await page.keyboard.press('Control+r');
        if (!next.status.containerStatuses[0].ready) {
            await expect(page.getByText('api in default restarted — server (' + next.status.containerStatuses[0].restartCount + ')', { exact: true })).toBeVisible();
        }
    }
    await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
    const inbox = page.getByRole('dialog', { name: 'Pod notifications' });
    await expect(inbox).toContainText('Restart × 2');
    await expect(inbox).toContainText('Ready observed');
    await inbox.getByLabel('Search alerts').fill('default');
    await page.keyboard.press('Enter');
    await expect(page.locator('.evidence-time')).toBeVisible();
    await expect(page.locator('.object-heading')).toContainText('api');
});

test('the last list time is stable across filtering and sorting and available in a narrow pane', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await launch(page, 'pods', 'desktop', connections);
    const list = page.locator('.inspection-list');
    const time = list.locator('.resource-listed');
    await expect(time).toBeVisible();
    await expect(time).toContainText(/Listed .* UTC/);
    const listed = await time.getAttribute('datetime');
    await list.getByRole('button', { name: 'Sort by Name', exact: true }).click();
    await list.getByLabel('Filter pods').first().fill('example-pod');
    await expect(list.locator('tr[data-index]')).toHaveCount(1);
    expect(await time.getAttribute('datetime')).toEqual(listed);
    await page.setViewportSize({ width: 900, height: 710 });
    await expect(time).toBeHidden();
    await list.getByRole('button', { name: /Resource refresh mode/ }).click();
    await expect(list.locator('.resource-listed-menu')).toHaveAttribute('datetime', listed!);
    await page.keyboard.press('Escape');
    await list.getByRole('button', { name: 'Refresh now' }).click();
    await expect(time).not.toHaveAttribute('datetime', listed!);
    await expect(time).toHaveAttribute('datetime', /Z$/);
});

test('the context strip follows the configured identity with keyboard switching and never reads credentials', async ({ page, browserName }) => {
    await page.addInitScript(() => {
        localStorage.setItem('kubikles_settings', JSON.stringify({ app: { startup: 'tabs' } }));
        localStorage.setItem('kubikles.workspace.contextTabs', JSON.stringify([
            { context: 'example', view: 'pods' }, { context: 'backup', view: 'nodes' },
        ]));
    });
    await launch(page, 'pods', 'desktop', {
        ...connections,
        GetFullContextDetail: { __responses: [connections.GetFullContextDetail] },
        SwitchContext: { __responses: [null, null] },
    });
    const tabs = page.getByRole('tablist', { name: 'Context tabs' });
    const account = page.locator('.context-account');
    await expect(tabs.getByRole('tab')).toHaveCount(2);
    await expect(account).toHaveAttribute('title', 'Kubeconfig identity · ops');
    await tabs.getByRole('tab', { name: 'example' }).press('End');
    await expect(account).toHaveAttribute('title', 'Kubeconfig identity · on-call');
    await expect(tabs.getByRole('tab', { name: 'backup' })).toBeFocused();
    await nextControl(page, browserName);
    await expect(page.getByRole('button', { name: 'Close backup' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tabs.getByRole('tab')).toHaveCount(1);
    await expect(account).toHaveAttribute('title', 'Kubeconfig identity · ops');
    expect(await page.evaluate(() => (window as any).fixtureCalls?.GetFullContextDetail)).toBeUndefined();
});

test('refresh menu changes polling mode with either a pointer or keyboard and keeps list context', async ({ page }) => {
    await launch(page, 'pods');
    const mode = page.getByRole('button', { name: /Resource refresh mode/ });
    await mode.click();
    await page.getByRole('menuitemradio', { name: '30s', exact: true }).click();
    await expect(mode).toHaveAccessibleName('Resource refresh mode: Refresh every 30 seconds');
    await expect(mode).toBeFocused();
    await mode.press('ArrowDown');
    await expect(page.getByRole('menuitemradio', { name: '30s', exact: true })).toBeFocused();
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await expect(mode).toHaveAccessibleName('Resource refresh mode: Watcher');
    await expect(page.locator('.inspection-list tbody')).toContainText('example-pod');
});

test('Jump to opens commands and keeps menu filtering separate, including on a narrow screen', async ({ page }) => {
    await launch(page, 'pods');
    const jump = page.getByRole('button', { name: 'Jump to commands and resources' });
    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    const input = dialog.getByRole('combobox', { name: 'Search commands and resources' });
    await expect(jump.locator('kbd')).toHaveText('⌘ K');
    await jump.press('Enter');
    await expect(input).toBeFocused();
    await input.press('Escape');
    await expect(jump).toBeFocused();
    for (const key of ['Meta+k', 'Control+k', 'Control+Shift+p']) {
        await page.keyboard.press(key);
        await expect(input).toBeFocused();
        await input.press('Escape');
        await expect(dialog).toHaveCount(0);
    }
    const sidebar = page.locator('#workspace-navigation');
    const toggle = page.getByRole('button', { name: 'Toggle navigation' });
    await page.setViewportSize({ width: 680, height: 748 });
    await expect(sidebar).toBeHidden();
    await toggle.press('Enter');
    await expect(sidebar).toBeVisible();
    const filter = page.getByRole('button', { name: 'Filter menu' });
    await filter.click();
    const search = page.getByRole('searchbox', { name: 'Search menu' });
    await expect(search).toBeFocused();
    await search.fill('pods');
    await expect(sidebar.getByText('Pods', { exact: true })).toBeVisible();
    await expect(sidebar.getByText('Nodes', { exact: true })).toHaveCount(0);
    await search.press('Escape');
    await expect(filter).toBeFocused();
    await expect(sidebar.getByText('Nodes', { exact: true })).toBeVisible();
    await jump.click();
    await expect(input).toBeFocused();
    await expect(sidebar).toBeHidden();
    await input.press('Escape');
    await expect(toggle).toBeVisible();
});

test('the Mac title bar keeps its controls inset at every zoom with navigation open or closed', async ({ page }) => {
    await launch(page, 'pods');
    const toggle = page.getByRole('button', { name: 'Toggle navigation' });
    await expect(page.locator('.kubikles-workspace')).toHaveAttribute('data-native-mac', 'true');
    for (const zoom of [1, 0.5, 1.5, 2]) {
        await page.evaluate(detail => window.dispatchEvent(new CustomEvent('zoom:apply', { detail })), zoom);
        await expect.poll(() => page.evaluate(() => Number(document.body.style.zoom))).toBe(zoom);
        const docked = page.viewportSize()!.width / zoom >= 870;
        for (const open of [docked, !docked]) {
            await expect(toggle).toHaveAttribute('aria-expanded', String(open));
            if (open) {
                await expect.poll(() => page.locator('.workspace-brand > span').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
            }
            await expect.poll(async () => (await toggle.boundingBox())?.x).toBeGreaterThanOrEqual(86);
            await toggle.press('Enter');
            await expect(toggle).toBeFocused();
        }
    }
});

test('a non-Mac desktop uses the leading edge and advertises Ctrl K', async ({ page }) => {
    await launch(page, 'pods', 'desktop', { __platform: 'linux' });
    const toggle = page.getByRole('button', { name: 'Toggle navigation' });
    await expect(page.locator('.workspace-jump kbd')).toHaveText('Ctrl K');
    await expect.poll(async () => (await toggle.boundingBox())?.x).toBeLessThan(20);
    await toggle.click();
    await expect(page.locator('.strip-commands kbd')).toHaveText('Ctrl K');
    await expect.poll(async () => (await toggle.boundingBox())?.x).toBeLessThan(20);
});

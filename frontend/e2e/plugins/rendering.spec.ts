import { expect, test } from '@playwright/test';
import { launch } from './bridge';
import { expectReachable, sizeWorkspace } from './rendering';

test('zoomed pod actions and dropdowns remain reachable within a short window', async ({ page }) => {
    const namespaces = Array.from({ length: 16 }, (_, i) => ({ metadata: { name: 'team-' + i, uid: String(i) } }));
    await launch(page, 'pods', 'desktop', { ListNamespaces: namespaces, ListNamespacesForContext: namespaces });
    const actions = page.getByRole('button', { name: 'Actions for example-pod', exact: true });
    await expect(actions).toBeVisible();
    await sizeWorkspace(page, 930, 550, 1.35);
    await actions.click();
    const menu = page.getByRole('group', { name: 'Actions for example-pod' });
    await expectReachable(menu);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();

    await page.getByRole('button', { name: /Resource refresh mode/ }).click();
    await expectReachable(page.getByRole('menu', { name: 'Resource refresh mode' }));
    await page.keyboard.press('Escape');
    await page.getByTitle('Search syntax help').click();
    await expectReachable(page.locator('.resource-search-help'));
    await page.getByRole('heading', { name: 'Pods', exact: true }).click();

    await page.getByRole('button', { name: 'All Namespaces', exact: true }).click();
    await sizeWorkspace(page, 850, 465, 1.5);
    await expectReachable(page.getByRole('textbox', { name: 'Search · Select Namespace' }));
    const list = page.getByRole('listbox', { name: /Select Namespace/ });
    await expectReachable(list);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    await expectReachable(list.getByRole('option').last());
});

test('zoomed dialogs keep both ends of the workflow on screen', async ({ page }) => {
    await launch(page, 'pods');
    await page.getByRole('button', { name: 'Choose columns', exact: true }).click();
    await sizeWorkspace(page, 850, 540, 1.25);
    await expectReachable(page.getByRole('button', { name: 'Apply columns' }));
    const close = page.getByRole('button', { name: 'Close column settings' });
    await expectReachable(close);
    await close.click();
    await page.getByRole('button', { name: 'Open command palette', exact: true }).click();
    await sizeWorkspace(page, 805, 495, 1.65);
    await expectReachable(page.locator('.command-window footer'));
    const search = page.locator('.command-window input');
    await expectReachable(search);
    await expect(search).toHaveCSS('border-top-width', '0px');
    await expectReachable(page.locator('.command-window aside'));
    await expectReachable(page.locator('.command-body button').first());
    await page.keyboard.press('Escape');
    await expect(search).toBeHidden();
});

test('zoomed lists separate sticky columns, row borders, search and view buttons', async ({ page }) => {
    await launch(page, 'pods');
    const first = page.locator('tr[data-index]').first();
    await expect(first).toBeVisible();
    await expect(page.locator('.resource-body table')).toHaveCSS('border-collapse', 'separate');
    expect(await first.locator('td').evaluateAll(cells =>
        cells.every(cell => getComputedStyle(cell).borderBottomStyle === 'solid'))).toBe(true);
    await sizeWorkspace(page, 1010, 620, 2);
    const filter = page.locator('.resource-query input');
    await expectReachable(filter);
    await page.locator('.resource-query svg').first().evaluate(icon => {
        const { x, y, width, height } = icon.getBoundingClientRect();
        if (document.elementFromPoint(x + width / 2, y + height / 2)?.tagName !== 'INPUT')
            throw new Error('The search icon blocks the input');
    });
    await expectReachable(page.getByTitle('Search syntax help'));
    await expectReachable(page.getByRole('button', { name: 'Choose columns', exact: true }));
});

test('a minimized inspector stays minimized across views and reopens on request', async ({ page }) => {
    await launch(page, 'pods');
    const grid = page.locator('.inspection-workspace');
    await grid.getByText('example-pod', { exact: true }).first().click();
    await grid.getByRole('button', { name: 'Minimize inspector' }).click();
    await page.locator('.workspace-sidebar nav').getByText('Deployments', { exact: true }).click();
    await expect(grid.getByRole('heading', { name: 'Deployments' })).toBeVisible();
    await expect(grid).toHaveAttribute('data-layout', 'list');
    await sizeWorkspace(page, 880, 560, 1.35);
    await expectReachable(page.locator('.resource-query'));
    await grid.getByRole('button', { name: 'Open inspector' }).click();
    await expect(grid).toHaveAttribute('data-layout', 'full');
    await grid.getByRole('button', { name: 'Back to Deployments' }).click();
    await expect(grid).toHaveAttribute('data-layout', 'list');
});

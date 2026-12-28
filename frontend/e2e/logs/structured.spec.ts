import { expect, test, type Page, type Locator } from '@playwright/test';

declare global {
    interface Window {
        logsFixture: {
            copied: string; saved: string; started: number; polled: number; fetched: number;
            append(count: number): void; switchContext(context: string): void; active(value: boolean): void;
        }
    }
}

const row = (page: Page, index: number) => page.locator('[data-log-idx]').nth(index);
const cell = (line: Locator, key: string) => line.locator(`[data-field="${key}"] [data-log-content]`);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const view = (page: Page) => page.getByLabel('Log view', { exact: true });
const headers = (page: Page) => page.locator('.log-heading button');

async function open(page: Page, query = '') {
    await page.goto('/e2e/logs/' + query);
    await expect(row(page, 0)).toBeVisible();
}

// Wheel events finish before Virtuoso has necessarily measured the newly mounted rows.
async function settled(scroller: Locator) {
    await scroller.evaluate(async el => {
        let signature = '';
        let stable = 0;
        while (stable < 4) {
            await new Promise(requestAnimationFrame);
            const first = el.querySelector<HTMLElement>('[data-log-idx]');
            const next = [el.scrollTop, el.scrollHeight, first?.dataset.logIdx, first?.getBoundingClientRect().top].join('/');
            stable = next === signature ? stable + 1 : 0;
            signature = next;
        }
    });
}

test.beforeEach(({ page }) => {
    page.on('pageerror', err => { throw err; });
});

test('keeps a long message within its track, next to aligned, resizable metadata', async ({ page }) => {
    await open(page);
    await expect(view(page)).toHaveValue('raw');
    await expect(row(page, 0)).toContainText('\\u002B00:00');
    await view(page).selectOption('columns');
    await expect(headers(page)).toHaveText(['Level', 'Message', 'Source']);
    await expect(cell(row(page, 0), '@message')).toHaveText('UTC +00:00');
    await expect(cell(row(page, 1), '@source')).toHaveText('…Inventory.Worker');
    await expect(cell(row(page, 2), '@message')).toHaveText('retry later');
    await expect(cell(row(page, 3), '@message')).toHaveText('plain startup');
    await expect(cell(row(page, 4), '@message')).toHaveText('{"msg":"truncated"');
    const long = cell(row(page, 1), '@message');
    const height = () => long.evaluate(el => el.clientHeight);
    await expect.poll(height).toBe(54);
    await button(page, 'Wrap lines').click();
    await expect.poll(height).toBe(18);
    await expect(long).toContainText('end of message');
    const source = page.getByRole('separator', { name: 'Resize Source' });
    await source.press('ArrowLeft');
    await expect(source).toHaveAttribute('aria-valuenow', '231');
    await page.setViewportSize({ width: 540, height: 650 });
    const pane = page.locator('[data-log-mode="columns"]');
    await expect.poll(() => pane.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    await pane.evaluate(el => { el.scrollLeft = 120; });
    const x = (locator: Locator) => locator.evaluate(el => el.getBoundingClientRect().left);
    expect(await x(cell(row(page, 1), '@source'))).toBeCloseTo(await x(headers(page).last()), 0);
    expect(await x(cell(row(page, 1), '@source'))).toBeCloseTo(await x(cell(row(page, 0), '@source')), 0);
    await view(page).selectOption('stacked');
    await expect.poll(() => page.locator('.log-layout').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect(cell(row(page, 1), '@message')).toHaveText(/end of message/);
    expect(await page.evaluate(() => window.logsFixture.fetched)).toBe(1);
});

test('remembers field order, visibility and width per context with a resettable workload override', async ({ page }) => {
    await open(page);
    await view(page).selectOption('columns');
    await button(page, 'Fields').click();
    const dialog = page.getByRole('dialog', { name: 'Log fields' });
    await expect(dialog).toContainText('3 structured in the last 5 entries');
    const field = (name: string) => dialog.getByRole('checkbox', { name, exact: true });
    await expect(field('Message')).toBeDisabled();
    await field('request.status').check();
    await button(page, 'Move request.status up').click();
    await button(page, 'Move request.status up').click();
    await field('Level').uncheck();
    await button(page, 'Done').click();
    await expect(headers(page)).toHaveText(['request.status', 'Message', 'Source']);
    const resize = page.getByRole('separator', { name: 'Resize request.status' });
    const handle = (await resize.boundingBox())!;
    await page.mouse.move(handle.x + 2, handle.y + 6);
    await page.mouse.down();
    await page.mouse.move(handle.x + 42, handle.y + 6, { steps: 4 });
    await page.mouse.up();
    await expect(resize).toHaveAttribute('aria-valuenow', '196');
    await page.reload();
    await expect(headers(page)).toHaveText(['request.status', 'Message', 'Source']);
    await expect(resize).toHaveAttribute('aria-valuenow', '196');
    await button(page, 'Fields').click();
    await dialog.getByLabel(/separate layout for demo\/checkout/).check();
    await field('Level').check();
    await field('request.status').uncheck();
    await button(page, 'Done').click();
    await view(page).selectOption('stacked');
    const layouts = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kubikles_log_layout_v1:'))
        .map(k => localStorage[k]).join('\n'));
    expect(layouts).not.toMatch(/Timeout|Worker|correlation_id|service":"checkout|example\.v1/);
    await open(page, '?workload=inventory');
    await expect(headers(page)).toHaveText(['request.status', 'Message', 'Source']);
    await open(page, '?context=second');
    await expect(view(page)).toHaveValue('raw');
    await open(page);
    await expect(view(page)).toHaveValue('stacked');
    await button(page, 'Fields').click();
    await button(page, 'Use context layout').click();
    await button(page, 'Done').click();
    await expect(headers(page)).toHaveText(['request.status', 'Message', 'Source']);
});

test('reveals hidden matches, filters exact values, and preserves the original payload for downloads and copy', async ({ page }) => {
    await open(page);
    await view(page).selectOption('columns');
    await button(page, 'Search logs').click();
    const input = page.getByPlaceholder('Search (Enter)...');
    await input.fill('+00:00');
    await input.press('Enter');
    await expect(row(page, 0).locator('mark')).toHaveText('+00:00');
    await input.fill('001');
    await input.press('Enter');
    await expect(page.getByText('2 matches', { exact: true })).toBeVisible();
    await button(page, 'Match in correlation_id').first().click();
    const details = page.getByRole('region', { name: 'Log entry' });
    await expect(details.locator('dd[data-field="correlation_id"] mark')).toHaveText('001');
    await button(page, 'Show correlation_id column').click();
    await expect(headers(page).last()).toHaveText('correlation_id');
    await button(page, 'Copy original').click();
    expect(await page.evaluate(() => window.logsFixture.copied)).toContain('UTC \\u002B00:00');
    await button(page, 'Filter to correlation_id value').click();
    await button(page, 'Search logs').click();
    await expect(page.locator('[data-log-idx]')).toHaveCount(2);
    await row(page, 1).getByRole('button', { name: 'Inspect log entry' }).click();
    await expect(details.locator('[data-field="@message"]')).toContainText('end of message');
    await expect(details.locator('[data-field="exception"]')).toHaveText('Long stack\n  at worker()');
    await button(page, 'Original').click();
    await expect(details.locator('pre')).toContainText('"level":"Error"');
    await button(page, 'Download loaded logs').click();
    await expect.poll(() => page.evaluate(() => window.logsFixture.saved)).toContain('retry later');
    await button(page, 'Close log entry').click();
    await button(page, 'Clear field filter').click();
    await expect(page.locator('[data-log-idx]')).toHaveCount(5);
});

test('uses explicit snapshot sources and supports the same field filter in multi-pod logs', async ({ page }) => {
    await open(page, '?snapshot');
    await view(page).selectOption('columns');
    await expect(headers(page)).toHaveText(['Time (UTC)', 'Pod', 'Container', 'Level', 'Message', 'Source']);
    await expect(cell(row(page, 0), '@pod')).toHaveText('pod-a');
    await expect(cell(row(page, 0), '@container')).toHaveText('app');
    await page.getByPlaceholder('Filter...').fill('+00:00');
    await expect(page.locator('[data-log-idx]')).toHaveCount(1);
    await row(page, 0).getByRole('button', { name: 'Inspect match in Message' }).click();
    await button(page, 'Filter to correlation_id value').click();
    await page.getByPlaceholder('Filter...').clear();
    await expect(page.locator('[data-log-idx]')).toHaveCount(2);
    await page.evaluate(() => window.logsFixture.switchContext('other'));
    await expect(page.locator('[data-log-idx]')).toHaveCount(0);
    await expect(button(page, 'Clear field filter')).toHaveCount(0);
});

test('streams without moving chosen columns, keeps the inspected entry and closes it when trimmed', async ({ page }) => {
    await open(page);
    await view(page).selectOption('columns');
    await expect.poll(() => page.evaluate(() => window.logsFixture.started)).toBeGreaterThan(0);
    await row(page, 0).locator('.log-inspect').click();
    const details = page.getByRole('region', { name: 'Log entry' });
    await page.evaluate(() => window.logsFixture.append(150));
    await expect(page.getByText('new 0', { exact: true })).toBeVisible();
    await expect(details.locator('dd[data-field="@message"]')).toHaveText('UTC +00:00');
    await expect(headers(page)).toHaveText(['Level', 'Message', 'Source']);
    await button(page, 'Fields').click();
    await page.getByRole('checkbox', { name: 'fresh', exact: true }).check();
    await button(page, 'Done').click();
    await expect(headers(page)).toHaveText(['Level', 'Message', 'Source', 'fresh']);
    await expect(page.locator('[data-log-idx="1000000"]')).toBeInViewport();
    await page.evaluate(() => window.logsFixture.append(55100));
    await expect(details).toHaveCount(0);
    await expect(page.getByText('new 55099', { exact: true })).toBeInViewport();
    await expect(headers(page)).toHaveText(['Level', 'Message', 'Source', 'fresh']);
    expect(await page.locator('[data-log-idx]').count()).toBeLessThan(100);
});

test('keeps the original scope in a stale tab and restores the tail after returning to a hidden tab', async ({ page }) => {
    await open(page);
    await view(page).selectOption('columns');
    await page.evaluate(() => window.logsFixture.active(false));
    await page.evaluate(() => window.logsFixture.append(400));
    await page.evaluate(() => window.logsFixture.active(true));
    await expect(page.getByText('new 399', { exact: true })).toBeInViewport();
    await page.evaluate(() => window.logsFixture.switchContext('second'));
    await expect(page.getByText(/Read-only: These logs/)).toBeVisible();
    await view(page).selectOption('stacked');
    await open(page, '?context=second');
    await expect(view(page)).toHaveValue('raw');
    await open(page);
    await expect(view(page)).toHaveValue('stacked');
});

test('preserves an inspected event across prepends and opens previous container logs in the same layout', async ({ page }) => {
    await open(page, '?history=200');
    await view(page).selectOption('columns');
    await expect(page.getByText('entry 196', { exact: true })).toBeVisible();
    const selected = page.locator('[data-log-idx]').filter({ hasText: 'entry 196' });
    await selected.locator('.log-inspect').click();
    const scroller = page.locator('[data-virtuoso-scroller]');
    await scroller.hover();
    await page.mouse.wheel(0, -6000);
    await expect(page.getByText('older history', { exact: true })).toBeInViewport();
    await expect(page.locator('.log-details dd[data-field="@message"]')).toHaveText('entry 196');
    await button(page, 'Show previous container logs').click();
    await expect(page.locator('.log-details')).toHaveCount(0);
    await expect(cell(row(page, 0), '@message')).toHaveText('previous container');
    await expect(view(page)).toHaveValue('columns');
});

async function copySelection(page: Page) {
    return page.evaluate(() => {
        let result = '';
        const copy = new Event('copy', { bubbles: true, cancelable: true });
        Object.defineProperty(copy, 'clipboardData', { value: { setData(_type: string, value: string) { result = value; } } });
        document.dispatchEvent(copy);
        return result;
    });
}

test('copies a multi-column selection even after its virtual rows are recycled', async ({ page }) => {
    await open(page, '?history=500');
    await view(page).selectOption('columns');
    await expect(page.getByText('entry 496', { exact: true })).toBeInViewport();
    await page.evaluate(() => {
        const start = document.querySelector('[data-log-idx="1000496"] [data-field="@message"] [data-log-content]')!;
        const end = document.querySelector('[data-log-idx="1000497"] [data-field="@message"] [data-log-content]')!;
        document.getSelection()!.setBaseAndExtent(start.firstChild!, 6, end.firstChild!, 5);
    });
    await expect(page.locator('.log-selection-overlay').first()).toBeVisible();
    const expected = '496\t—\ninfo\tentry';
    expect(await copySelection(page)).toBe(expected);
    await page.locator('[data-virtuoso-scroller]').hover();
    await page.mouse.wheel(0, -4000);
    await expect(page.getByText('entry 496', { exact: true })).toHaveCount(0);
    expect(await copySelection(page)).toBe(expected);
});

test('preserves the reader’s place while reflowing history and receiving new rows', async ({ page }) => {
    await open(page, '?history=500');
    await view(page).selectOption('columns');
    const scroller = page.locator('[data-virtuoso-scroller]');
    await settled(scroller);
    await scroller.hover();
    await page.mouse.wheel(0, -4000);
    await expect(page.getByText('entry 496', { exact: true })).toHaveCount(0);
    await settled(scroller);
    const id = await scroller.evaluate(el => {
        const top = el.getBoundingClientRect().top;
        return Array.from(el.querySelectorAll<HTMLElement>('[data-log-idx]'))
            .find(row => row.getBoundingClientRect().top >= top + 50)?.dataset.logIdx;
    });
    const anchor = page.locator(`[data-log-idx="${id}"]`);
    await expect(anchor).toBeInViewport();
    await view(page).selectOption('stacked');
    await settled(scroller);
    await expect(anchor).toBeInViewport();
    await page.evaluate(() => window.logsFixture.append(120));
    await button(page, 'Fields').click();
    await expect(page.getByRole('checkbox', { name: 'fresh', exact: true })).toBeAttached();
    await button(page, 'Done').click();
    await expect(anchor).toBeInViewport();
    await view(page).selectOption('raw');
    await settled(scroller);
    await expect(anchor).toBeInViewport();
});

test('decodes merged prefixes and searches polling updates without starting a stream', async ({ page }) => {
    await open(page, '?polling');
    await view(page).selectOption('columns');
    await button(page, 'app').click();
    await page.getByText('All Containers', { exact: true }).click();
    await expect(cell(row(page, 0), '@container')).toHaveText('sidecar');
    await button(page, 'pod-a').click();
    await page.getByText('All Pods', { exact: true }).click();
    await expect(cell(row(page, 0), '@pod')).toHaveText('pod-a');
    await expect(cell(row(page, 0), '@message')).toHaveText('UTC +00:00');
    await expect(cell(row(page, 0), '@container')).toHaveText('sidecar');
    await row(page, 0).locator('.log-inspect').click();
    await button(page, 'Copy original').click();
    expect(await page.evaluate(() => window.logsFixture.copied)).toMatch(/^\{"schema"/);
    await button(page, 'Close log entry').click();
    await button(page, 'Search logs').click();
    await page.getByPlaceholder('Search (Enter)...').fill('polled');
    await page.getByPlaceholder('Search (Enter)...').press('Enter');
    await expect(page.getByText('1 match', { exact: true })).toBeVisible({ timeout: 9500 });
    await expect(page.locator('.log-message mark')).toHaveText('polled');
    expect(await page.evaluate(() => window.logsFixture.started)).toBe(0);
});

test('moves Message by dragging the header and keeps a clipped search hit readable in Details', async ({ page }) => {
    await open(page);
    await view(page).selectOption('columns');
    const message = (await button(page, 'Move Message').boundingBox())!;
    const source = (await button(page, 'Move Source').boundingBox())!;
    await page.mouse.move(message.x + message.width / 2, message.y + 6);
    await page.mouse.down();
    await page.mouse.move(source.x + source.width / 2, source.y + 6, { steps: 12 });
    await page.mouse.up();
    await expect(headers(page)).toHaveText(['Level', 'Source', 'Message']);
    await page.reload();
    await expect(headers(page)).toHaveText(['Level', 'Source', 'Message']);
    await page.keyboard.press('Control+f');
    await page.getByPlaceholder('Search (Enter)...').fill('end of message');
    await page.getByPlaceholder('Search (Enter)...').press('Enter');
    await button(page, 'Match in Message').click();
    await expect(page.locator('.log-details dd mark')).toBeInViewport();
});

test('keeps search on the same entries across raw and decoded views, including original-only hits', async ({ page }) => {
    await open(page);
    await button(page, 'Search logs').click();
    const input = page.getByPlaceholder('Search (Enter)...');
    await input.fill('+00:00');
    await input.press('Enter');
    await button(page, 'Decoded match').click();
    await expect(page.locator('.log-details dd[data-field="@message"] mark')).toHaveText('+00:00');
    await button(page, 'Close log entry').click();
    await button(page, 'Only matching lines').click();
    await view(page).selectOption('columns');
    await expect(row(page, 0).locator('mark')).toHaveText('+00:00');
    await input.fill('\\u002B');
    await input.press('Enter');
    await button(page, 'Match in Original').click();
    await expect(page.locator('.log-details pre mark')).toHaveText('\\u002B');
    await button(page, 'Close log entry').click();
    await button(page, 'Fields').click();
    await page.getByRole('searchbox', { name: 'Find a field' }).fill('app time');
    await page.getByRole('checkbox', { name: 'App time', exact: true }).check();
    await button(page, 'Done').click();
    await expect(cell(row(page, 0), '@appTime')).toHaveText('14:20:18.374');
    await button(page, 'Show timestamps').click();
    await expect(cell(row(page, 0), '@time')).toHaveText('14:20:18.374');
    await expect(page.getByText('1 match', { exact: true })).toBeVisible();
    await button(page, 'Search logs').click();
    await expect(page.locator('[data-log-idx]')).toHaveCount(5);
    expect(await page.evaluate(() => window.logsFixture.fetched)).toBe(1);
});

test('light logs keep source names, Fields and severity readable across layouts', async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
        const root = document.documentElement;
        root.dataset.themeType = 'light';
        root.style.setProperty('--color-text', '#192439');
        root.style.setProperty('--color-background', '#f7f9fc');
        root.style.setProperty('--color-surface', '#fff');
    });
    const contrast = (locator: Locator) => locator.evaluate(el => {
        // The canvas resolves both rgb() and computed color-mix() values to sRGB.
        const ctx = document.createElement('canvas').getContext('2d')!;
        const luminance = (color: string) => {
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, n => n / 255)
                .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const bg = luminance(getComputedStyle(document.documentElement).getPropertyValue('--color-background'));
        return (bg + 0.05) / (luminance(getComputedStyle(el).color) + 0.05);
    });
    await button(page, 'app').click();
    await page.getByText('All Containers', { exact: true }).click();
    const name = row(page, 0).locator('.log-prefix');
    await expect(name).toHaveText('[sidecar]');
    expect(await contrast(name)).toBeGreaterThanOrEqual(4.5);
    expect(await contrast(button(page, 'Fields'))).toBeGreaterThanOrEqual(4.5);
    for (const layout of ['columns', 'stacked']) {
        await view(page).selectOption(layout);
        const level = cell(row(page, 0), '@level');
        await expect(level).toHaveText('Information');
        expect(await contrast(level)).toBeGreaterThanOrEqual(4.5);
    }
});

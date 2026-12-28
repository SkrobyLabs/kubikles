import { expect, test, type Page } from '@playwright/test';
import { createServer } from 'node:http';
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

test('comparison keeps each identity, aligns additions and navigates change blocks', async ({ page }) => {
    const diff = { sourceExists: true, targetExists: true, hasChanges: true, changeCount: 2,
        changes: [{ type: 'added', path: 'kind', new: 'Pod' }, { type: 'changed', path: 'replicas', old: '1', new: '2' }],
        unifiedDiff: '--- first\n+++ second\n apiVersion: v1\n+kind: Pod\n spec:\n-  replicas: 1\n+  replicas: 2\n' };
    await launch(page, 'pods', 'desktop', { DiffResources: { __responses: [diff, diff, diff] } });
    await page.getByRole('button', { name: 'Actions for example-pod' }).click();
    await page.getByRole('button', { name: 'Set as comparison source' }).click();
    await page.getByRole('button', { name: 'Actions for second-pod' }).click();
    await page.getByRole('button', { name: /Compare with.*example-pod/ }).click();
    const review = page.locator('.manifest-review');
    await expect(review.locator('.manifest-labels b').first()).toContainText('example / default / pod / example-pod');
    await expect(review.getByText('spec:', { exact: true })).toHaveCount(2);
    await review.focus();
    await page.keyboard.press('ArrowDown');
    await expect(review.locator('[aria-current=true]')).toContainText('replicas');
    await review.getByLabel('Changes only').check();
    await expect(review.getByText('spec:', { exact: true })).toHaveCount(0);
    await review.getByRole('button', { name: 'Changes', exact: true }).click();
    await expect(review.getByText('added · kind')).toBeVisible();
    await page.getByRole('button', { name: 'Swap', exact: true }).click();
    await expect(review.locator('.manifest-labels b').first()).toContainText('second-pod');
    await page.getByLabel('Include server-managed fields and status').check();
    await expect.poll(() => page.evaluate(() => (window as any).fixtureCalls.DiffResources.at(-1)[8])).toEqual(['metadata.annotations.kubectl.kubernetes.io/last-applied-configuration']);
});

test('scan ranks affected objects and distinguishes skipped rules from clean findings', async ({ page }) => {
    const finding = (name: string, ruleID: string) => ({ ruleID, ruleName: ruleID + ' pressure', category: 'workloads',
        severity: 'critical', description: 'Memory is high', resource: { kind: 'Pod', namespace: 'default', name } });
    await launch(page, 'issue-detector', 'desktop', { GetPodYaml: JSON.stringify({ kind: 'Pod', metadata: meta('example-pod'), spec: { containers: [] }, status: { phase: 'Running' } }), RunIssueScan: { findings: [
        finding('example-pod', 'SMALL'), finding('example-pod', 'WIDE'), finding('other', 'WIDE') ],
        rulesRun: 2, durationMs: 1300, resourcesFetched: { pods: 4 }, skippedRules: { READ1: 'nodes unavailable' },
        errors: ['failed to fetch nodes: forbidden'] } });
    await page.getByRole('button', { name: 'Scan', exact: true }).click();
    await expect(page.getByRole('button', { name: /pressure/ }).first()).toContainText('WIDE');
    await page.getByText(/Scan coverage · 1 skipped/).click();
    await expect(page.getByText(/nodes unavailable/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check list access' })).toBeVisible();
    await page.getByRole('button', { name: /WIDE pressure/ }).click();
    await page.getByRole('button', { name: /pod\/example-pod/ }).click();
    await page.getByRole('button', { name: 'Pin finding' }).click();
    await expect(page.getByRole('button', { name: 'Pinned', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Inspect example-pod' }).click();
    await expect(page.locator('.object-heading')).toContainText('example-pod');
});

test('notes preview formatting and carry only resource metadata into a pinned editor', async ({ page }) => {
    await launch(page, 'pods');
    await page.getByText('example-pod', { exact: true }).first().click();
    await page.getByText('Diagnostics', { exact: true }).click();
    await page.getByText('Scratch Pad', { exact: true }).click();
    const read = () => page.evaluate(() => localStorage.getItem('kubikles.scratchpad.content'));
    const editor = page.locator('.monaco-editor .view-lines').first();
    await expect(editor).toContainText('saved-draft');
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await page.getByLabel('Syntax highlighting').selectOption('json');
    await editor.click();
    await page.keyboard.insertText('{"ok":true}');
    await page.getByRole('button', { name: 'Format', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Apply formatting' })).toBeVisible();
    expect(await read()).toBe('{"ok":true}');
    await page.getByRole('button', { name: 'Apply formatting' }).click();
    await expect.poll(read).toContain('\n  "ok": true');
    await page.getByRole('button', { name: 'Insert context' }).click();
    await expect.poll(read).toContain('example /');
    await page.getByRole('button', { name: 'Format', exact: true }).click();
    await page.getByRole('button', { name: /Go to line/ }).click();
    await page.getByRole('button', { name: 'Insert link' }).click();
    const inserted = await read();
    expect(inserted).toContain('KUBIKLES_LINK_PodDetails_');
    expect(inserted).not.toContain('containers');
    await page.getByRole('button', { name: 'Pin notes' }).click();
    await expect(page.getByRole('tab', { name: /Scratch Pad/ })).toBeVisible();
    await expect(page.locator('.monaco-editor .view-lines').first()).toContainText('KUBIKLES_LINK_PodDetails_');
    expect(await read()).toBe(inserted);
});

test('a failed browser listener keeps its original pod and Stop available', async ({ page }) => {
    await launch(page, 'embedded-browser', 'desktop', {
        GetEmbeddedBrowserStatus: { status: 'running', podName: 'browser-x', namespace: 'default', context: 'example',
            localPort: 51001, listener: 'error', listenerError: 'Port unavailable' },
    });
    await expect(page.getByText('browser-x', { exact: true })).toBeVisible();
    await expect(page.getByText(/Port unavailable/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stop Browser' })).toBeEnabled();
    await expect(page.locator('iframe[title="Embedded Browser"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Open Port Forwards' }).click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('kubikles_active_view'))).toBe('portforwards');
});

test('embedded browser preserves an active page through listener refresh and supports explicit reload and cleanup', async ({ page }) => {
    // Use a real loopback document so typing, navigation and reload cross an iframe origin.
    const server = createServer((req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.setHeader('Cache-Control', 'no-store');
        res.end(req.url === '/result?filter=orders'
            ? '<h1>Orders service</h1>'
            : '<form action="/result"><label>Service <input name="filter"></label><button>Find</button></form>');
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    try {
        const addr = server.address();
        if (!addr || typeof addr === 'string') throw new Error('Missing test listener');
        const running = { status: 'running', context: 'example', podName: 'browser-x', podUID: 'helper-1',
            namespace: 'default', localPort: addr.port, listener: 'running', forwardID: 'browser-listener' };
        await page.clock.install();
        await launch(page, 'embedded-browser', 'desktop', {
            GetEmbeddedBrowserStatus: { __responses: [running] }, StopEmbeddedBrowser: { __responses: [null] },
        });
        const frame = page.frameLocator('iframe[title="Embedded Browser"]');
        const field = frame.getByLabel('Service');
        await field.click();
        await field.fill('orders');
        await page.clock.fastForward(5300);
        await expect.poll(() => page.evaluate(() => (window as any).fixtureCalls.GetEmbeddedBrowserStatus.length)).toBeGreaterThan(1);
        await expect(field).toHaveValue('orders');
        await frame.getByRole('button', { name: 'Find' }).click();
        await expect(frame.getByRole('heading', { name: 'Orders service' })).toBeVisible();
        await page.getByRole('button', { name: 'Reload', exact: true }).click();
        await expect(field).toHaveValue('');
        await page.getByRole('button', { name: 'Stop Browser' }).click();
        await expect(page.locator('iframe[title="Embedded Browser"]')).toHaveCount(0);
        await expect(page.getByText(/Listener stopped.*example.*browser-x/)).toBeVisible();
        expect(await page.evaluate(() => (window as any).fixtureCalls.StopEmbeddedBrowser)).toEqual([[]]);
    } finally {
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
});

test('merged logs preserve full source identity, explicit levels and exact evidence across equal timestamps', async ({ page }) => {
    const podName = 'orders-worker-reconcile-77cc7f9c97-5fnlb';
    const timestamp = '2026-08-01T05:45:12.387442Z';
    const line = { namespace: 'default', podName, container: 'api', timestamp, message: 'WARN retrying payment', color: '#3B82F6' };
    await launch(page, 'multi-log-viewer', 'desktop', { GetMultiPodLogs: [
        line, { ...line, container: 'worker', message: '{"level":"info","message":"no error"}' },
        { ...line, message: 'queued payment' },
    ] });
    await page.getByRole('button', { name: 'Label Selector' }).click();
    await page.getByPlaceholder('app=nginx').fill('app=orders');
    await page.getByRole('button', { name: 'Fetch Logs' }).click();
    const rows = page.locator('.log-line');
    const warning = rows.filter({ hasText: 'retrying payment' });
    const source = warning.locator('.log-source span');
    await expect(source).toHaveText('default/' + podName + '/api');
    await expect.poll(() => source.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const stamp = warning.getByRole('button', { name: /Mark log time/ });
    await expect(stamp).toHaveText('05:45:12.387');
    await stamp.click();
    await expect(rows.locator('button[aria-pressed=true]')).toHaveCount(1);
    await page.getByRole('button', { name: 'Pin line', exact: true }).click();
    await page.getByRole('button', { name: 'Pinned evidence' }).click();
    const evidence = page.getByRole('dialog', { name: 'Pinned evidence' });
    await expect(evidence).toContainText(timestamp + ' WARN retrying payment');
    await expect(evidence).not.toContainText('no error');
    await evidence.getByRole('button', { name: 'Close evidence' }).click();
    const level = page.getByLabel('Log level', { exact: true });
    await level.selectOption('Warning');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('retrying payment');
    await level.selectOption('Info');
    await expect(rows).toContainText('no error');
    await level.selectOption('Unspecified');
    await expect(rows).toContainText('queued payment');
    await level.selectOption('Error');
    await expect(page.getByText('No logs match your filter')).toBeVisible();
    for (const name of ['Scroll to top', 'Scroll to bottom', 'Download logs']) {
        await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
    }
    await level.selectOption('');
    await expect(rows).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'Download logs', exact: true })).toBeEnabled();
});

test('structured merged logs keep a filtered line and its exact source through a late arrival', async ({ page }) => {
    const timestamp = '2026-09-02T11:04:20.123456789Z';
    const target = { namespace: 'default', podName: 'orders', container: 'worker', timestamp,
        message: '{"Level":"Information","message":"order received","requestId":"r7"}' };
    const other = { ...target, container: 'proxy', message: 'level=warn msg="slow response" requestId=r8' };
    const late = { ...other, timestamp: '2026-09-02T11:04:19.3Z', message: 'connected' };
    await launch(page, 'multi-log-viewer', 'desktop', { GetMultiPodLogs: { __responses: [[other, target], [late, other, target]] } });
    await page.getByRole('button', { name: 'Label Selector' }).click();
    await page.getByPlaceholder('app=nginx').fill('app=orders');
    await page.getByRole('button', { name: 'Fetch Logs' }).click();
    const view = page.getByLabel('Log view', { exact: true });
    await view.selectOption('columns');
    const row = page.locator('.log-row').filter({ hasText: 'order received' });
    await row.locator('.log-inspect').click();
    await page.getByRole('button', { name: 'Filter to requestId value' }).click();
    await view.selectOption('stacked');
    await page.getByLabel('Log level', { exact: true }).selectOption('Info');
    await expect(page.locator('.log-row')).toHaveCount(1);
    await row.getByRole('button', { name: /Inspect log line at/ }).click();
    await page.getByRole('button', { name: /Follow · 3s/ }).click();
    await expect(page.getByText('1 / 3 lines')).toBeVisible();
    await page.getByRole('button', { name: 'Pause all' }).click();
    await expect(row).toHaveAttribute('data-focused', 'true');
    await page.getByRole('button', { name: 'Pin line', exact: true }).click();
    await page.getByRole('button', { name: 'Pinned evidence' }).click();
    const evidence = page.getByRole('dialog', { name: 'Pinned evidence' });
    await expect(evidence).toContainText('worker');
    await expect(evidence).toContainText(timestamp + ' ' + target.message);
    await expect(evidence).not.toContainText('slow response');
});

import { expect, test, type Page } from '@playwright/test';
import { launch, nextControl } from './bridge';
import { expectReachable, sizeWorkspace } from './rendering';

test('inspector keeps the same pod, filter and tab when resizing, expanding and returning', async ({ page }) => {
    await launch(page, 'pods');
    const grid = page.locator('.inspection-workspace');
    const search = grid.locator('.inspection-list input[type=text]').first();
    await search.fill('example-pod');
    const row = grid.locator('tbody tr').filter({ hasText: 'example-pod' });
    await expect(grid.locator('tbody tr').filter({ hasText: 'second-pod' })).toHaveCount(0);
    await row.click();
    await expect(grid).toHaveAttribute('data-layout', 'side');
    const tab = grid.getByRole('tab', { name: /example-pod/ });
    await expect(tab).toBeVisible();
    const divider = grid.getByRole('separator', { name: 'Resize inspector' });
    const size = Number(await divider.getAttribute('aria-valuenow'));
    await divider.press('ArrowLeft');
    await expect(divider).toHaveAttribute('aria-valuenow', String(size + 32));
    await grid.getByRole('button', { name: 'Dock below list' }).click();
    await expect(grid).toHaveAttribute('data-layout', 'below');
    await grid.getByRole('button', { name: 'Expand inspector' }).click();
    await expect(row).toBeHidden();
    await grid.getByRole('button', { name: 'Back to Pods' }).click();
    await expect(row).toBeVisible();
    await expect(search).toHaveValue('example-pod');
    await row.click();
    await expect(grid).toHaveAttribute('data-layout', 'below');
    await page.setViewportSize({ width: 584, height: 690 });
    await expect(grid).toHaveAttribute('data-layout', 'full');
    await expect(tab).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(row).toBeVisible();
    await expect(search).toHaveValue('example-pod');
    await tab.click();
    await expect(grid.getByRole('button', { name: 'Back to Pods' })).toBeVisible();
});

test('column preview, keyboard order, width and visibility agree with the rendered pod list', async ({ page }) => {
    await launch(page, 'pods');
    const row = page.locator('tbody tr').filter({ hasText: 'example-pod' });
    await expect(row).toBeVisible();
    const open = page.getByRole('button', { name: 'Choose columns', exact: true });
    await open.click();
    const dialog = page.getByRole('dialog', { name: 'Choose columns' });
    await expect(dialog.locator('.column-preview')).toContainText('example-pod');
    await expect(dialog.getByRole('checkbox', { name: 'Name', exact: true })).toBeDisabled();
    await expect(dialog.getByRole('checkbox', { name: 'Status', exact: true })).toBeDisabled();
    await dialog.getByLabel('CPU width in pixels').fill('175');
    await dialog.getByRole('checkbox', { name: 'Memory', exact: true }).press('Alt+ArrowUp');
    await dialog.getByRole('checkbox', { name: 'Controlled By', exact: true }).uncheck();
    await dialog.getByRole('button', { name: 'Apply columns' }).click();
    await expect(dialog).toHaveCount(0);
    const fields = await row.locator('td[data-field]').evaluateAll(cells => cells.map(c => c.getAttribute('data-field')));
    expect(fields.slice(0, 5)).toEqual(['name', 'namespace', 'status', 'memory', 'cpu']);
    await expect(row.locator('[data-field="controlledBy"]')).toHaveCount(0);
    await expect(row.locator('[data-field="cpu"]')).toHaveAttribute('style', /175px/);
    await open.click();
    await dialog.getByRole('button', { name: 'Reset' }).click();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(row.locator('[data-field="cpu"]')).toHaveAttribute('style', /175px/);
});

test('a saved comparison keeps its search separate and previews inaccessible scope', async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem('kubikles_savedviews', JSON.stringify([
            { id: 'missing', name: 'Restricted', namespace: ['not-listed'], query: 'api', resourceType: 'pods', hiddenColumns: [], columnFilters: {} },
        ]));
    });
    await launch(page, 'pods');
    const search = page.getByLabel('Filter Pods', { exact: true });
    await search.fill('example-pod');
    const views = page.getByRole('button', { name: 'Saved views', exact: true });
    await views.click();
    const dialog = page.getByRole('dialog', { name: 'Saved views' });
    await expect(dialog).toContainText('not-listed is missing');
    await dialog.getByText('Save current view', { exact: false }).click();
    await dialog.getByLabel('View name').fill('Example only');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog.getByRole('heading', { name: 'Example only' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close saved views' }).click();
    await search.fill('second-pod');
    await views.click();
    await dialog.getByRole('button', { name: 'Example only' }).click();
    await dialog.getByRole('button', { name: 'Compare beside list' }).click();
    const comparison = page.locator('.comparison-sheet');
    await expect(comparison).toContainText('example-pod');
    await expect(comparison).not.toContainText('second-pod');
    await expect(search).toHaveValue('second-pod');
    await expect(page.locator('.resource-body tbody')).toContainText('second-pod');
});

const t0 = Date.parse('2026-05-15T12:00:00Z');
const sample = (value: number, minute: number) => ({ value, timestamp: t0 + minute * 60000 });
const pod = (name: string, cpu = '500m', memory = '30Mi') => ({
    kind: 'Pod', metadata: { namespace: 'default', name, uid: 'uid-' + name },
    spec: { nodeName: 'worker-1', containers: [{ name: 'app', image: 'example:v1', resources: {
        requests: { cpu, memory }, limits: { cpu: '3', memory: '4Gi' },
    } }] },
    status: { phase: 'Running', conditions: [{ type: 'PodScheduled', status: 'True', message: 'Scheduled by the test scheduler' }] },
});
const node = {
    kind: 'Node', metadata: { name: 'worker-1', uid: 'node-1', labels: { 'topology.kubernetes.io/zone': 'eu-b' } },
    spec: {}, status: {
        capacity: { cpu: '4', memory: '8Gi', pods: '80' }, allocatable: { cpu: '3500m', memory: '7Gi', pods: '74' },
        conditions: [{ type: 'Ready', status: 'True' }, {
            type: 'MemoryPressure', status: 'True', reason: 'LowMemory', lastTransitionTime: new Date(t0 + 60000).toISOString(),
        }],
    },
};
const nodes = {
    ListNodes: [node], ListPodsForNode: [pod('cpu-pod', '2'), pod('mem-pod', '100m', '2Gi')],
    GetLivePodMetrics: { available: true, source: 'k8s', metrics: [
        { namespace: 'default', name: 'cpu-pod', nodeCpuCapacity: 4000, nodeMemCapacity: 8589934592, cpuUsage: 1500, memoryUsage: 8000000, cpuCommitted: 2000, memCommitted: 31457280 },
        { namespace: 'default', name: 'mem-pod', nodeCpuCapacity: 4000, nodeMemCapacity: 8589934592, cpuUsage: 150, memoryUsage: 512000000, cpuCommitted: 150, memCommitted: 2147483648 },
    ] },
    GetLiveNodeMetrics: { available: true, source: 'k8s', metrics: [
        { name: 'worker-1', cpuUsage: 1650, memoryUsage: 520000000, cpuCapacity: 3500, memCapacity: 7516192768,
            cpuRequested: 2100, memRequested: 2178940928, cpuCommitted: 2150, memCommitted: 2178940928, podCount: 2, podCapacity: 74 },
    ] },
    GetMetricsEventMarkers: [],
    ReadMetricsHistory: {
        node: { cpu: { usage: [sample(1, 0), sample(.5, 1), sample(.8, 2)] }, memory: { usage: [sample(500000, 0)] } },
        nodeMemory: { rangeStartMs: t0, rangeEndMs: t0 + 120000, stepMs: 60000,
            memory: { kubeletAvailable: [sample(4200000000, 0), sample(2000000000, 1)] } },
    },
};

test('pod inspection aligns uneven readings and pins the exact identity and time', async ({ page }) => {
    await launch(page, 'pods', 'desktop', { ListPods: [pod('checkout')], GetMetricsEventMarkers: [], ReadMetricsHistory: {
        pod: { containers: [{ container: 'app', cpu: [sample(20, 0), sample(42, 2)], memory: [sample(50000000, 1), sample(40000000, 2)] }] },
    } });
    const row = page.locator('tbody tr').filter({ hasText: 'checkout' });
    await row.press('Enter');
    await expect(page.getByText('Scheduled by the test scheduler')).toBeVisible();
    await page.locator('.object-tabs').getByText('Metrics', { exact: true }).click();
    const pair = page.locator('.metric-pair').first();
    await expect(pair).toContainText('42.0m');
    await pair.getByRole('button', { name: 'Previous sample' }).click();
    await expect(pair.locator('.metric-current').first()).toContainText('No sample');
    await expect(pair.locator('time')).toContainText('12:01:00 UTC');
    await pair.getByRole('button', { name: 'Memory', exact: true }).click();
    await expect(pair.locator('.metric-plot').first()).toBeHidden();
    await pair.getByText('Pin reading').click();
    await page.getByRole('button', { name: 'Pinned evidence' }).click();
    const evidence = page.getByRole('dialog', { name: 'Pinned evidence' });
    await expect(evidence).toContainText('uid-checkout');
    await expect(evidence).toContainText('12:01:00 UTC');
    await evidence.getByText('Use as reference time').click();
    await expect(row).toBeVisible();
});

test('pod conditions separate the transition time from status and reason at wide and narrow widths', async ({ page }) => {
    const transition = '2026-05-15T11:54:00Z';
    const samplePod = pod('checkout');
    const conditions = [
        { type: 'PodScheduled', status: 'True', lastTransitionTime: transition },
        { type: 'Ready', status: 'False', reason: 'ContainersNotReady', message: 'Waiting for worker', lastTransitionTime: transition },
    ];
    await launch(page, 'pods', 'desktop', { ListPods: [{ ...samplePod, status: { ...samplePod.status, conditions } }] });
    await page.locator('tbody tr').filter({ hasText: 'checkout' }).press('Enter');
    const details = page.locator('.object-details:visible').last();
    await expect(details.getByText('Waiting for worker')).toBeVisible();
    for (const width of [1280, 580]) {
        await page.setViewportSize({ width, height: 760 });
        for (const { type, reason } of conditions) {
            const row = details.locator('.detail-pair').filter({ hasText: type });
            if (reason) await expect(row).toContainText(reason);
            await expect(row.locator('time')).toHaveAttribute('datetime', transition);
            await expect.poll(() => row.evaluate(el => {
                const status = el.querySelector('strong')!.parentElement!.getBoundingClientRect();
                const stamp = el.querySelector('time')!.getBoundingClientRect();
                return (stamp.left - status.right >= 8 || stamp.top - status.bottom >= 3)
                    && stamp.right <= el.getBoundingClientRect().right + 1;
            })).toBe(true);
        }
    }
});

test('node inspection ranks requests separately from usage and shows pressure transitions', async ({ page }) => {
    await launch(page, 'nodes', 'desktop', nodes);
    await page.getByText('worker-1', { exact: true }).first().click();
    const capacity = page.getByRole('region', { name: 'Capacity and allocation' });
    await expect(capacity).toContainText('1.6 cores');
    await expect(capacity).toContainText('520.0 MB');
    await expect(capacity).toContainText('3.5 cores');
    await expect(capacity).toContainText('4.0 cores');
    await expect(page.locator('.object-heading')).toContainText('MemoryPressure');
    await expect(page.locator('.node-condition').filter({ hasText: 'MemoryPressure' })).toContainText('LowMemory');
    await expect(page.locator('.inspection-card').first()).toContainText('Kubernetes Metrics API');
    const rows = page.locator('.resident-entry');
    await expect(rows.first()).toContainText('mem-pod');
    await page.getByRole('group', { name: 'Rank pods by' }).getByText('CPU').click();
    await expect(rows.first()).toContainText('cpu-pod');
    await page.getByRole('group', { name: 'Measurement' }).getByText('Usage').click();
    await expect(rows.first()).toContainText('1.5 cores');
    await expect(page.locator('.inspection-card').first()).not.toContainText('usage unavailable');
    await page.locator('.object-tabs').getByText('Diagnostics').click();
    await expect(page.locator('.metric-pair')).toContainText('Available memory');
    await page.locator('.metric-event-list summary').click();
    await page.getByText(/MemoryPressure · True/).first().click();
    await expect(page.locator('.metric-scrub time')).toContainText('12:01:00 UTC');
});

test('topology exposes request modes, actual usage and keyboard inspection', async ({ page }) => {
    await launch(page, 'nodes', 'desktop', nodes);
    await page.getByTitle('Topology view').click();
    await page.getByRole('button', { name: 'CPU requests' }).click();
    const square = page.locator('[data-pod-uid="uid-cpu-pod"]');
    await square.focus();
    const tooltip = page.getByRole('tooltip').filter({ hasText: 'cpu-pod' });
    await expect(tooltip).toContainText('Requested');
    await expect(tooltip).toContainText('Usage');
    await expect(tooltip).toContainText('Committed');
    await page.getByRole('button', { name: 'Memory requests' }).click();
    await square.press('Enter');
    await expect(page.locator('.object-title')).toContainText('cpu-pod');
});

test('metrics overview ranks pod usage, distinguishes fetch and sample age and opens history', async ({ page }) => {
    await launch(page, 'metrics-overview', 'desktop', {
        ...nodes, GetLiveNodeMetrics: { ...nodes.GetLiveNodeMetrics, listed: 2, oldestSampleAt: Date.now() - 300000 },
        GetLivePodMetrics: { ...nodes.GetLivePodMetrics, listed: 3 }, GetPodYaml: JSON.stringify(pod('mem-pod')),
        ReadMetricsHistory: { pod: { containers: [{ container: 'app', cpu: [sample(12, 0)], memory: [sample(1335000, 0)] }] } },
    });
    const live = page.getByRole('region', { name: 'Live consumption' });
    await expect(live).toContainText('Oldest sample 5m ago');
    await expect(live).toContainText('1 of 2 listed nodes reporting');
    await expect(live).toContainText('allocatable resources on each node');
    await live.getByRole('button', { name: 'Pods', exact: true }).click();
    await expect(live).toContainText('2 of 3 listed pods reporting');
    await expect(live).toContainText('total node capacity');
    await expect(live).toContainText('Sample age unknown');
    const first = live.locator('tbody tr').first();
    await expect(first).toContainText('cpu-pod');
    await live.getByRole('button', { name: 'Memory', exact: true }).click();
    await expect(first).toContainText('mem-pod');
    await first.getByText('History →').click();
    await page.locator('.metric-pair').first().getByText('Pin reading').click();
    await page.getByRole('button', { name: 'Pinned evidence' }).click();
    await expect(page.getByRole('dialog', { name: 'Pinned evidence' })).toContainText('mem-pod');
});

test('provider coverage is opt-in and distinguishes daily samples from retention', async ({ page }) => {
    await launch(page, 'metrics-settings');
    const service = page.getByRole('article', { name: 'ops/prometheus', exact: true });
    await expect(service).toContainText('Retention unknown');
    await service.getByText('Test 30-day coverage').click();
    const report = service.getByRole('region', { name: 'Observed workload history' });
    await expect(report).toContainText('15 of 31 checks · Oldest sample 14d ago');
    await expect(report).toContainText('1 of 31 checks · Today only');
    expect(await page.evaluate(() => (window as any).metricCalls.selections)).toEqual([]);
    await page.getByText('Rescan', { exact: true }).click();
    await expect(report).toHaveCount(0);
});

const namespaceData = {
    kind: 'Namespace', metadata: { name: 'default', uid: 'ns-1' }, status: { phase: 'Active' },
};
const quota = {
    metadata: { name: 'budget', uid: 'quota-1', namespace: 'default' },
    spec: { hard: { 'requests.cpu': '2', pods: '40' } },
    status: { hard: { 'requests.cpu': '2', pods: '40' }, used: { 'requests.cpu': '1500m', pods: '12' } },
};

test('namespace inspection retains visible counts and flags incomplete health and headroom', async ({ page }) => {
    await launch(page, 'namespaces', 'desktop', {
        ListNamespaces: [namespaceData], GetNamespaceResourceCounts: { pods: 2, services: 0, unavailable: { secrets: 'Access denied' } },
        ListPods: [pod('checkout')], ListDeployments: { __fail: 'Forbidden to list deployments' }, ListResourceQuotas: [quota],
    });
    const row = page.locator('.resource-body tbody tr').first();
    await row.press('Enter');
    const detail = page.locator('.object-details:visible').last();
    await expect(detail).toContainText('Access denied');
    await expect(detail.getByRole('button', { name: '0 Services' })).toBeVisible();
    await detail.getByRole('button', { name: 'Health' }).click();
    await expect(detail).toContainText('Unknown · partial');
    await expect(detail).toContainText('requests.cpu · 25%');
    await expect(detail).toContainText('Access denied · Deployment');
    await page.getByRole('button', { name: 'Namespace health', exact: true }).click();
    await expect(detail).toContainText('requests.cpu · 25%');
    await detail.getByText('Scope this tab', { exact: true }).click();
    await expect(page.locator('.resource-body')).toContainText('checkout');
});

test('signed priority order leads to explicit pod assignments in the same inspector', async ({ page }) => {
    const makeClass = (name: string, value: number) => ({ kind: 'PriorityClass', metadata: { name, uid: name }, value, globalDefault: value === 0, preemptionPolicy: 'Never' });
    await launch(page, 'priorityclasses', 'desktop', {
        ListPriorityClasses: [makeClass('batch', -100), makeClass('web', 0), makeClass('live', 800)],
        ListPods: [{ ...pod('batch-work'), spec: { ...pod('batch-work').spec, priorityClassName: 'batch', priority: -100 } }, pod('not-assigned')],
    });
    const values = page.locator('.priority-value');
    await expect(values).toHaveText(['800', '0', '-100']);
    await page.locator('.resource-body tbody tr').last().press('Enter');
    await page.getByRole('button', { name: 'Find pods' }).click();
    const matches = page.getByRole('table', { name: 'Related pods' });
    await expect(matches).toContainText('batch-work');
    await expect(matches).not.toContainText('not-assigned');
    await matches.getByRole('button', { name: /batch-work/ }).click();
    await expect(page.getByText('Scheduled by the test scheduler')).toBeVisible();
});

const logTarget = pod('checkout');
const issue = {
    metadata: { namespace: 'default', name: 'checkout.problem', uid: 'event-456', creationTimestamp: '2026-05-15T12:00:00Z' },
    type: 'Warning', reason: 'BackOff', message: 'Retrying checkout', count: 4,
    involvedObject: { kind: 'Pod', namespace: 'default', name: 'checkout', uid: 'uid-checkout', fieldPath: 'spec.containers{app}' },
    firstTimestamp: '2026-05-15T12:00:00Z', lastTimestamp: '2026-05-15T12:01:00Z',
};
const logFixtures = {
    ListPods: [logTarget], GetPodYaml: JSON.stringify(logTarget), ListEvents: [issue],
    GetPodLogs: {
        __current: '2026-05-15T12:00:58.141111111Z Before retry\n2026-05-15T12:01:01.120000002Z After retry\n',
        __previous: '2026-05-15T11:59:00.123456789Z Failed retry on previous container\n',
    },
    GetPodLogsBefore: { logs: '', hasMore: false }, GetPodLogsAfter: { logs: '', hasMore: false },
};

test('event groups retain counts and jump to output near the last occurrence', async ({ page }) => {
    await launch(page, 'events', 'desktop', logFixtures);
    await expect(page.locator('.resource-body')).toContainText('Retrying checkout');
    await page.getByRole('button', { name: 'Group by object' }).click();
    const group = page.locator('.event-group').first();
    await expect(group).toContainText('4 occurrences');
    await group.locator('summary').click();
    await group.getByText('Mark last').click();
    await group.getByText('Logs at this time').last().click();
    await expect(page.locator('[data-marker=true]')).toContainText('After retry');
    expect(await page.evaluate(() => (window as any).logReads[0])).toEqual(['default', 'checkout', 'app', true, false, '2026-05-15T12:00:30.000Z']);
});

test('previous logs preserve search and pin exact line and source identity', async ({ page }) => {
    await launch(page, 'pods', 'desktop', logFixtures);
    await page.locator('.resource-body tbody tr').first().press('Enter');
    await page.getByRole('button', { name: 'Open logs' }).click();
    const logs = page.locator('.log-viewer');
    await expect(logs).toContainText('After retry');
    await logs.getByRole('button', { name: 'Search logs' }).click();
    const input = logs.locator('.log-search input').first();
    await input.fill('retry');
    await input.press('Enter');
    await logs.getByRole('button', { name: 'Show previous container logs' }).click();
    await expect(logs).toContainText('previous container');
    await expect(input).toHaveValue('retry');
    await logs.getByRole('button', { name: 'Show timestamps' }).click();
    await logs.getByRole('button', { name: /Inspect log line at/ }).first().click();
    await logs.getByText('Pin previous line').click();
    await page.getByRole('button', { name: 'Pinned evidence' }).click();
    const evidence = page.getByRole('dialog', { name: 'Pinned evidence' });
    await expect(evidence).toContainText('uid-checkout');
    await expect(evidence).toContainText('11:59:00.123456789Z');
    await expect(evidence).toContainText('Previous container logs');
});

test('event log jump refuses to follow a replacement pod with an identical name', async ({ page }) => {
    await launch(page, 'events', 'desktop', { ...logFixtures, GetPodYaml: JSON.stringify({
        ...logTarget, metadata: { ...logTarget.metadata, uid: 'replacement' },
    }) });
    await page.locator('.resource-body tbody tr').first().press('Enter');
    await page.getByText('Logs at this time').first().click();
    await expect(page.getByText('This name now belongs to another object.')).toBeVisible();
    expect(await page.evaluate(() => (window as any).logReads)).toBeUndefined();
});

const meta = (name: string, owner?: { kind: string; metadata: { name: string; uid: string } }) => ({
    name, namespace: 'default', uid: name + '-uid', creationTimestamp: '2026-05-01T00:00:00Z',
    ownerReferences: owner ? [{ kind: owner.kind, controller: true, name: owner.metadata.name, uid: owner.metadata.uid }] : [],
});
const deployment = { kind: 'Deployment', metadata: meta('orders'),
    spec: { replicas: 2, selector: { matchLabels: { app: 'orders' } }, template: { spec: { containers: [{ name: 'api', image: 'app:v2' }] } } },
    status: { readyReplicas: 1, updatedReplicas: 2, availableReplicas: 1, replicas: 2 } };
const replica = (n: number) => ({ kind: 'ReplicaSet', metadata: {
    ...meta('orders-' + n, deployment), annotations: { 'deployment.kubernetes.io/revision': String(n) } },
    spec: { replicas: n === 2 ? 2 : 0, template: { spec: { containers: [{ name: 'api', image: 'app:v' + n }] } } },
    status: { replicas: n === 2 ? 2 : 0, readyReplicas: n === 2 ? 1 : 0 },
});
const rollout = { ListDeployments: [deployment], GetDeploymentYaml: JSON.stringify(deployment),
    ListReplicaSets: [replica(1), replica(2), { ...replica(3), metadata: meta('no-owner') }],
    ListPods: [{ ...pod('orders-current'), metadata: meta('orders-current', replica(2)) },
        { ...pod('orders-old'), metadata: meta('orders-old', replica(1)) }] };

test('deployment revisions compare retained templates and only show pods from the selected set', async ({ page }) => {
    await launch(page, 'deployments', 'desktop', rollout);
    const list = page.locator('.resource-body');
    await expect(list).toContainText('Desired');
    await expect(list).toContainText('Updated');
    await expect(list).toContainText('Available');
    await list.locator('tbody tr').first().press('Enter');
    const table = page.getByRole('table', { name: 'Retained revisions' });
    await expect(table.locator('tbody tr')).toHaveCount(2);
    await table.getByText('Revision 2').click();
    const diff = page.getByRole('table', { name: 'Changed fields' });
    await expect(diff).toContainText('spec.containers.api.image');
    await expect(diff).toContainText('app:v1');
    await expect(diff).toContainText('app:v2');
    await expect(page.getByRole('table', { name: 'Related pods' })).toContainText('orders-current');
    await expect(page.getByRole('table', { name: 'Related pods' })).not.toContainText('orders-old');
});

test('replica owner groups separate missing controller references from retained sets', async ({ page }) => {
    await launch(page, 'replicasets', 'desktop', rollout);
    await expect(page.locator('.resource-body')).toContainText('orders-1');
    await page.getByRole('button', { name: 'Group by owner' }).click();
    await expect(page.getByText('2 retained')).toBeVisible();
    await page.getByText('2 retained').click();
    await page.getByText('Revision 2').click();
    await expect(page.getByRole('table', { name: 'Related pods' })).toContainText('orders-current');
    await page.getByText('Missing controller only').click();
    await expect(page.locator('.event-group')).toHaveCount(1);
    await expect(page.locator('.event-group')).toContainText('No controller reference');
});

const sts = { kind: 'StatefulSet', metadata: meta('db'),
    spec: { replicas: 2, ordinals: { start: 3 }, serviceName: 'db', selector: { matchLabels: { app: 'db' } },
        volumeClaimTemplates: [{ metadata: { name: 'data' } }], template: deployment.spec.template },
    status: { replicas: 2, readyReplicas: 1, currentRevision: 'db-old', updateRevision: 'db-new' } };
const claim = { kind: 'PersistentVolumeClaim', metadata: meta('data-db-4'), spec: {
    resources: { requests: { storage: '2Gi' } }, storageClassName: 'fast',
}, status: { phase: 'Pending' } };
const claimEvent = { ...issue, involvedObject: { kind: claim.kind, name: claim.metadata.name, uid: claim.metadata.uid, namespace: 'default' },
    message: 'Waiting for the volume provisioner' };

test('a nonzero StatefulSet ordinal identifies its revision, binding and events', async ({ page }) => {
    await launch(page, 'statefulsets', 'desktop', { ListStatefulSets: [sts], GetStatefulSetYaml: JSON.stringify(sts),
        ListPVCs: [claim], ListEvents: [claimEvent], ListPods: [{ ...pod('db-4'), metadata: { ...meta('db-4', sts), labels: { 'controller-revision-hash': 'db-old' } },
            spec: { ...pod('db-4').spec, volumes: [{ name: 'data', persistentVolumeClaim: { claimName: 'data-db-4' } }] },
            status: { phase: 'Pending', conditions: [{ type: 'Ready', status: 'False' }] } }],
    });
    await page.locator('.resource-body tbody tr').first().press('Enter');
    const slots = page.getByRole('region', { name: 'Ordinal placement' });
    await expect(slots).toContainText('Ordinals · 3–4');
    await slots.getByText('Slot 4').click();
    await expect(slots).toContainText('db-old');
    await expect(slots).toContainText('Mounted reference · Pending');
    await expect(slots).toContainText('Waiting for the volume provisioner');
});

test('daemon coverage separates hard mismatches from unscheduled, unavailable and unknown', async ({ page }) => {
    const daemon = { kind: 'DaemonSet', metadata: meta('agent'),
        spec: { selector: { matchLabels: { app: 'agent' } }, template: { spec: { nodeSelector: { pool: 'web' }, containers: [] } } },
        status: { desiredNumberScheduled: 3, currentNumberScheduled: 1, numberReady: 0, numberUnavailable: 3 } };
    const nodes = [1,2,3,4].map(i => ({ ...node, metadata: { name: 'node-' + i, uid: 'node-' + i, labels: { pool: i === 4 ? 'batch' : 'web' } } }));
    await launch(page, 'daemonsets', 'desktop', { ListDaemonSets: [daemon], ListNodes: nodes,
        ListPods: [
            { ...pod('lost'), metadata: meta('lost', daemon), spec: { nodeName: 'node-1' }, status: { conditions: [{ type: 'Ready', status: 'False' }] } },
            { ...pod('pending'), metadata: meta('pending', daemon), spec: { affinity: { nodeAffinity: { requiredDuringSchedulingIgnoredDuringExecution: {
                nodeSelectorTerms: [{ matchFields: [{ key: 'metadata.name', operator: 'In', values: ['node-2'] }] }] } } } },
                status: { phase: 'Pending', conditions: [{ type: 'PodScheduled', message: 'Insufficient cpu' }] } },
        ] });
    await page.locator('.resource-body tbody tr').first().press('Enter');
    const placement = page.getByRole('region', { name: 'DaemonSet coverage' });
    for (const state of ['Unavailable', 'Unscheduled', 'Ineligible', 'Unknown'])
        await expect(placement.locator('[data-state="' + state + '"]')).toHaveCount(1);
    await placement.locator('[data-state="Unscheduled"]').click();
    await expect(placement).toContainText('Insufficient cpu');
});

const cron = {
    kind: 'CronJob', metadata: meta('nightly'), spec: { schedule: '0 8 * * *', timeZone: 'Asia/Bangkok',
        suspend: true, concurrencyPolicy: 'Forbid', jobTemplate: { spec: { template: deployment.spec.template } } },
    status: { active: [{ name: 'nightly-1' }] },
};
const job = { kind: 'Job', metadata: meta('nightly-1', cron), spec: { completions: 1, template: deployment.spec.template },
    status: { startTime: issue.firstTimestamp, failed: 1, conditions: [{ type: 'Failed', status: 'True', lastTransitionTime: issue.lastTimestamp }] } };
const failed = { ...pod('nightly-attempt'), metadata: meta('nightly-attempt', job), status: { phase: 'Failed',
    containerStatuses: [{ name: 'app', state: { terminated: { exitCode: 137, reason: 'OOMKilled',
        startedAt: issue.firstTimestamp, finishedAt: issue.lastTimestamp } } }] } };
const jobFixtures = { ...logFixtures, ListJobs: [job], ListPods: [failed], GetPodYaml: JSON.stringify(failed), ListCronJobs: [cron] };

test('failed jobs show the last exit with a bounded duration and the exact pod logs', async ({ page }) => {
    await launch(page, 'jobs', 'desktop', jobFixtures);
    const list = page.locator('.resource-body');
    for (const field of ['Succeeded', 'Failed', 'Active', 'Duration']) await expect(list).toContainText(field);
    await list.locator('tbody tr').first().press('Enter');
    const attempts = page.getByRole('region', { name: 'Job attempts' });
    await expect(attempts).toContainText('OOMKilled');
    await expect(attempts).toContainText('Exit 137');
    await expect(attempts).toContainText('1m');
    await attempts.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(page.locator('.log-viewer')).toContainText('After retry');
    expect(await page.evaluate(() => (window as any).logReads[0][1])).toBe('nightly-attempt');
});

test('suspended CronJob separates zoned projections and retained Jobs from actual runs', async ({ page }) => {
    await launch(page, 'cronjobs', 'desktop', jobFixtures);
    await expect(page.locator('.resource-body')).toContainText('Asia/Bangkok');
    await page.locator('.resource-body tbody tr').first().press('Enter');
    const schedule = page.getByRole('region', { name: 'Schedule and owned Jobs' });
    await expect(schedule).toContainText('Suspended · Times show');
    await expect(schedule).toContainText('Forbid');
    await schedule.getByRole('button', { name: 'Later' }).click();
    await expect(schedule).toContainText('Projection 2 / 10');
    await expect(schedule.locator('time')).toHaveAttribute('datetime', /T01:00:00.000Z/);
    await schedule.getByText('nightly-1').click();
    await expect(page.getByRole('region', { name: 'Job attempts' })).toContainText('Exit 137');
});

const certText = '-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----';
const tlsSecret = { metadata: { ...meta('web-tls'), resourceVersion: '42', annotations: { copy: 'PRIVATE-ANNOTATION' } },
    type: 'kubernetes.io/tls', data: { 'tls.crt': btoa(certText), 'tls.key': btoa('SYNTHETIC-ONLY') } };
const secretRefs = {
    ListSecretsMetadata: [{ metadata: tlsSecret.metadata, dataKeys: 2, type: tlsSecret.type }], GetSecretYaml: JSON.stringify(tlsSecret),
    ListIngresses: [{ metadata: meta('gateway'), spec: { tls: [{ secretName: 'web-tls', hosts: ['api.example.org', 'old.other.org'] }] } }],
    ListPods: [{ metadata: meta('sidecar'), spec: { containers: [{ name: 'app', env: [
        { name: 'TLS_KEY', valueFrom: { secretKeyRef: { name: 'web-tls', key: 'tls.key' } } },
    ] }] } }],
    ListDaemonSets: { __fail: 'forbidden' },
};
test('Secret keys show visible consumers, mask by default and never echo change values', async ({ page }) => {
    await launch(page, 'secrets', 'desktop', secretRefs);
    const row = page.locator('.inspection-list tbody tr').filter({ hasText: 'web-tls' });
    await expect(row).toContainText('2 keys');
    await row.click();
    const editor = page.locator('.data-editor');
    await editor.getByRole('button', { name: 'tls.key' }).click();
    await expect(editor.getByLabel('Value', { exact: true })).toHaveCount(0);
    await editor.getByRole('button', { name: 'Find consumers' }).click();
    await expect(editor).toContainText('could not list DaemonSet');
    await editor.getByRole('button', { name: /TLS_KEY/ }).click();
    await expect(editor).toContainText('spec.containers[0].env[0].valueFrom.secretKeyRef.key');
    await editor.getByRole('button', { name: 'Reveal for 30s' }).click();
    await expect(editor.getByPlaceholder('Value', { exact: true })).toHaveValue('SYNTHETIC-ONLY');
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(editor.getByPlaceholder('Value', { exact: true })).toHaveCount(0);
    await editor.getByRole('button', { name: 'Replace value' }).click();
    await editor.getByPlaceholder('Value', { exact: true }).fill('NEW-SYNTHETIC');
    await editor.getByRole('button', { name: 'Review changes' }).click();
    const review = editor.getByRole('table', { name: 'Masked Secret changes' });
    await expect(review).toContainText('tls.key');
    await expect(review).toContainText('Masked');
    for (const text of ['SYNTHETIC', btoa('NEW-SYNTHETIC'), btoa('SYNTHETIC-ONLY'), 'PRIVATE-ANNOTATION'])
        await expect(editor).not.toContainText(text);
});

test('ConfigMap draft keeps binary bytes, detects a newer revision and blocks a stale save', async ({ page }) => {
    const original = { metadata: { name: 'test-map', namespace: 'default', uid: '1', resourceVersion: '40' },
        data: { chain: 'before' }, binaryData: { image: '/w==' } };
    const changed = { ...original, metadata: { ...original.metadata, resourceVersion: '41' }, data: { chain: 'another' } };
    await launch(page, 'configmaps', 'desktop', { GetConfigMapYaml: { __responses: [JSON.stringify(original), JSON.stringify(changed)] } });
    await page.locator('.inspection-list tbody tr').filter({ hasText: 'test-map' }).click();
    const editor = page.locator('.data-editor');
    await editor.getByPlaceholder('Value', { exact: true }).fill('new draft');
    await expect(editor).toContainText('Edited');
    await editor.getByRole('button', { name: /image/ }).click();
    await expect(editor.getByPlaceholder('Value', { exact: true })).toHaveValue('/w==');
    await editor.getByRole('button', { name: 'Review changes' }).click();
    await expect(editor).toContainText('revision changed to 41');
    await expect(editor).toContainText('new draft');
    await expect(editor).toContainText('another');
    await expect(editor.getByRole('button', { name: 'Save changes' })).toBeDisabled();
});

test('TLS viewer steps through possible issuers and checks only explicitly linked TLS hosts', async ({ page }) => {
    const cert = (name: string, issuer: string) => ({
        isCertificate: true, daysUntilExpiry: 35, validityPercentage: 60, notBefore: '2025-01-01', notAfter: '2027-01-01',
        subjectRaw: 'CN=' + name, issuerRaw: 'CN=' + issuer, subject: { commonName: name }, issuer: { commonName: issuer },
    });
    await launch(page, 'secrets', 'desktop', { ...secretRefs, GetAllCertificateInfo: [
        { ...cert('example.org', 'intermediate'), dnsNames: ['*.example.org'] }, cert('intermediate', 'root'),
    ] });
    await page.locator('.inspection-list tbody tr').filter({ hasText: 'web-tls' }).click();
    await page.getByRole('button', { name: 'Find consumers' }).click();
    await expect(page.locator('.data-editor')).toContainText('gateway');
    await page.getByRole('button', { name: 'View certificate details' }).click();
    const viewer = page.getByRole('dialog', { name: 'Certificate details' });
    await expect(viewer).toContainText('SAN matches *.example.org');
    await expect(viewer).toContainText('No matching DNS SAN');
    await viewer.getByRole('button', { name: 'Inspect possible issuer · 2' }).click();
    await expect(viewer).toContainText('Issuer absent from the bundle');
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(page.locator('.data-editor')).toBeVisible();
});

test('a timed reveal expires and saving only the reviewed key retains its sibling and original revision', async ({ page }) => {
    const next = { ...tlsSecret, data: { ...tlsSecret.data, 'tls.key': btoa('REPLACED') } };
    await launch(page, 'secrets', 'desktop', { ...secretRefs, UpdateSecretYaml: { __responses: [null] },
        GetSecretYaml: { __responses: [tlsSecret, tlsSecret, tlsSecret, { ...next, metadata: { ...next.metadata, resourceVersion: '43' } }].map(d => JSON.stringify(d)) } });
    await page.locator('.inspection-list tbody tr').filter({ hasText: 'web-tls' }).click();
    const editor = page.locator('.data-editor');
    await editor.getByRole('button', { name: 'tls.key' }).click();
    await page.clock.install();
    await editor.getByRole('button', { name: 'Reveal for 30s' }).click();
    await expect(editor.getByPlaceholder('Value', { exact: true })).toHaveValue('SYNTHETIC-ONLY');
    await page.clock.fastForward(31000);
    await expect(editor.getByPlaceholder('Value', { exact: true })).toHaveCount(0);
    await editor.getByRole('button', { name: 'Replace value' }).click();
    await editor.getByPlaceholder('Value', { exact: true }).fill('REPLACED');
    await editor.getByRole('button', { name: 'Review changes' }).click();
    await editor.getByRole('button', { name: 'Save changes' }).click();
    await expect(editor).toContainText('rev 43');
    const writes = await page.evaluate(() => (window as any).fixtureCalls.UpdateSecretYaml);
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0][2])).toEqual(next);
});

const autoscaler = { metadata: meta('orders-scale'), spec: { scaleTargetRef: { kind: 'Deployment', name: 'orders' },
    minReplicas: 1, maxReplicas: 8, metrics: ['cpu', 'memory'].map(name => ({ type: 'Resource', resource: {
        name, target: { type: 'Utilization', averageUtilization: 65 },
    } })) }, status: { currentReplicas: 2, desiredReplicas: 3,
    currentMetrics: [{ type: 'Resource', resource: { name: 'memory', current: { averageUtilization: 80 } } }],
    conditions: [{ type: 'ScalingActive', reason: 'FailedGetResourceMetric', status: 'False', message: 'No CPU sample' }] } };
const requestQuota = { metadata: meta('budget'), spec: { hard: { 'requests.cpu': '1', 'requests.memory': '4Gi' } },
    status: { used: { 'requests.cpu': '900m', 'requests.memory': '2Gi' } } };

test('autoscaler metrics stay paired when the CPU sample is unavailable', async ({ page }) => {
    await launch(page, 'hpas', 'desktop', { ListHPAs: [autoscaler] });
    await page.locator('.inspection-list tbody tr').filter({ hasText: 'orders-scale' }).click();
    const grid = page.getByRole('table', { name: 'Scaling metrics' });
    await expect(grid.locator('tr').filter({ hasText: 'memory' })).toContainText('80%');
    await grid.locator('tr').filter({ hasText: 'cpu' }).getByRole('button', { name: 'Unavailable' }).click();
    await expect(page.locator('.inspection-card').filter({ hasText: 'Observed and target' })).toContainText('FailedGetResourceMetric');
});

test('stale disruption budgets distinguish expression selectors from all pods', async ({ page }) => {
    const budget = { metadata: { ...meta('web-slo'), generation: 4 },
        spec: { minAvailable: 2, selector: { matchExpressions: [{ key: 'tier', operator: 'In', values: ['web'] }] } },
        status: { observedGeneration: 3, currentHealthy: 1, desiredHealthy: 2, disruptionsAllowed: 0 } };
    await launch(page, 'pdbs', 'desktop', { ListPDBs: [budget], ListPods: [
        { metadata: { ...meta('web-1'), labels: { tier: 'web' } } }, { metadata: meta('other-1') },
    ] });
    const row = page.locator('.inspection-list tbody tr').filter({ hasText: 'web-slo' });
    await expect(row).toContainText('Stale');
    await row.click();
    const table = page.getByRole('table', { name: 'Related pods' });
    await expect(table).toContainText('web-1');
    await expect(table).not.toContainText('other-1');
    await expect(page.locator('.object-details')).toContainText('tier In (web)');
});

test('quota comparison orders headroom within a resource and links exact admission messages', async ({ page }) => {
    const small = { ...requestQuota, metadata: meta('smaller'), status: { used: { 'requests.cpu': '980m' } } };
    await launch(page, 'resourcequotas', 'desktop', { ListResourceQuotas: [requestQuota, small], ListEvents: [
        { metadata: meta('rejected'), reason: 'FailedCreate', message: 'exceeded quota: budget, requested: cpu=1' },
        { metadata: meta('other'), reason: 'FailedCreate', message: 'exceeded quota: budget-dev, requested: cpu=1' },
    ] });
    await page.getByRole('button', { name: 'Headroom', exact: true }).click();
    const table = page.getByRole('table', { name: 'Quota headroom' });
    await expect(table.locator('tbody tr').first()).toContainText('smaller');
    await table.getByRole('button', { name: 'budget', exact: true }).first().click();
    await page.getByRole('button', { name: 'Find admission events' }).click();
    await expect(page.locator('.object-details:visible')).toContainText('exceeded quota: budget,');
    await expect(page.locator('.object-details:visible')).not.toContainText('budget-dev');
});

test('container and claim requests use distinct bounds', async ({ page }) => {
    await launch(page, 'limitranges', 'desktop', { ListLimitRanges: [{ metadata: meta('defaults'),
        spec: { limits: [{ type: 'Container', min: { cpu: '50m' }, max: { cpu: '1' } },
            { type: 'PersistentVolumeClaim', min: { storage: '1Gi' } }] } }] });
    await page.locator('.inspection-list tbody tr').filter({ hasText: 'defaults' }).click();
    await page.getByLabel('Container request', { exact: true }).fill('2');
    await expect(page.getByText('Above maximum', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Claim', exact: true }).click();
    await page.getByLabel('PersistentVolumeClaim request').fill('500Mi');
    await expect(page.getByText('Below minimum', { exact: true })).toBeVisible();
});

test('renewal estimates freeze a common reference across leases', async ({ page }) => {
    const lease = (name: string, when: string) => ({ metadata: meta(name),
        spec: { holderIdentity: 'worker', renewTime: when, leaseDurationSeconds: 15 } });
    await launch(page, 'leases', 'desktop', { ListLeases: [
        lease('early', '2020-01-01T00:00:00Z'), lease('late', '2090-01-01T00:00:00Z'),
    ] });
    await page.getByRole('button', { name: 'Renewals', exact: true }).click();
    await page.getByRole('button', { name: 'Freeze time' }).click();
    const table = page.getByRole('table', { name: 'Lease timing' });
    await expect(table).toContainText('Possible clock skew');
    await expect(table).toContainText('Past estimate');
    await expect(page.getByRole('button', { name: 'Resume clock' })).toBeVisible();
});

test('scale preview shows projected resources and blocks a same-name replacement', async ({ page }) => {
    const item = { ...deployment, spec: { ...deployment.spec, template: { spec: { containers: [{ name: 'api', image: 'api',
        resources: { requests: { cpu: '250m', memory: '512Mi' } } }] } } } };
    await launch(page, 'deployments', 'desktop', { ...rollout, ListDeployments: [item], ListResourceQuotas: [requestQuota],
        ListHPAs: [autoscaler], GetDeploymentYaml: JSON.stringify(item), ScaleDeployment: { __responses: [null] } });
    await page.locator('.inspection-list tbody tr').filter({ hasText: 'orders' }).click();
    await page.getByTitle('Click to scale').click();
    const dialog = page.getByRole('dialog', { name: 'Scale Deployment' });
    await dialog.getByLabel('New replica count').fill('4');
    await expect(dialog).toContainText('+500m');
    await expect(dialog).toContainText('+1 GiB');
    await expect(dialog).toContainText('-400m');
    await expect(dialog).toContainText('orders-scale may override');
    await page.evaluate((next) => {
        (window as any).kubikles.app.GetDeploymentYaml = async () => JSON.stringify(next);
    }, { ...item, metadata: { ...meta('orders'), uid: 'replaced' } });
    await dialog.getByRole('button', { name: 'Scale', exact: true }).click();
    await expect(dialog).toContainText('another object');
    expect(await page.evaluate(() => (window as any).fixtureCalls?.ScaleDeployment)).toBeUndefined();
});

test('assistant reviews a redacted excerpt, sends only selected lines and handles late, rapid and cancelled events', async ({page}) => {
    await launch(page,'events','desktop',{
        ...logFixtures,
        ListEvents:[{...issue,message:'Retrying checkout\npassword=exposed\nstaff-only-note'}],
        CheckAIProvider:{available:true,provider:'Fixture provider',status:'Ready'},
        GetAIProviders:[{id:'anthropic-api',vendor:'claude',accessMode:'api',name:'Fixture provider',available:true,status:'Ready'}],
        GetAIModels:[{value:'anthropic-api/sonnet',label:'Fixture model',provider:'anthropic-api'}],
        StartAISession:{__responses:['mock-session']}, SendAIMessage:{__responses:[true,true]},
        ClearAISession:{__responses:['empty-session']}, CancelAIRequest:{__responses:[null]},
    });
    await page.getByRole('button',{name:'Group by object'}).click();
    const group = page.locator('.event-group').first();
    await group.locator('summary').click();
    await group.getByRole('button',{name:'Pin event'}).first().click();
    await page.getByRole('button',{name:'AI Assistant',exact:true}).click();
    const panel = page.locator('.ai-panel');
    await expect(panel).toContainText('Fixture provider');
    await panel.getByText('Pinned evidence · 0 attached').click();
    await panel.locator('.ai-excerpts input').first().check();
    const input = panel.getByLabel('Ask about Kubernetes');
    await input.fill('Why the retries?\ntoken=remove-me');
    await panel.getByRole('button',{ name:'Review' }).click();
    const dialog = page.getByRole('dialog',{name:'Review prompt'});
    await expect(dialog).toContainText('anthropic-api/sonnet');
    await expect(dialog).not.toContainText('exposed');
    await dialog.getByLabel('Remove E1 line 3').click();
    await expect(dialog).not.toContainText('staff-only-note');
    expect(await page.evaluate(() => (window as any).fixtureCalls.SendAIMessage)).toBeUndefined();
    await dialog.getByRole('button',{name:'Send'}).click();
    const calls = await page.evaluate(() => (window as any).fixtureCalls.SendAIMessage);
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toContain('Resource list view: events');
    expect(calls[0][1]).toContain('Retrying checkout');
    expect(calls[0][1]).toContain('[masked]');
    expect(calls[0][1]).not.toMatch(/staff-only-note|exposed|remove-me/);
    expect(calls[0][3]).toBe('anthropic-api/sonnet');
    expect(calls[0][8]).toBe('example');
    await page.evaluate(() => {
        const emit = (e:unknown) => (window as any).emitFixture('ai:response',{sessionId:'mock-session',generation:1,...e as any});
        emit({chunk:'See '}); emit({chunk:'the first retry in E1.'}); emit({done:true,usage:{outputTokens:42}});
        emit({chunk:'late answer'});
    });
    await expect(panel).toContainText('See the first retry in E1.');
    await expect(panel).toContainText('42 tokens');
    await expect(panel).not.toContainText('late answer');
    await input.fill('Thanks');
    await input.press('Enter');
    await dialog.getByRole('button',{name:'Send'}).click();
    await panel.getByTitle('Stop',{ exact:true }).click();
    await panel.getByTitle('Chat history').click();
    await panel.getByTitle('Delete conversation').first().click();
    await expect(panel).toContainText('What are you investigating?');
    expect(await page.evaluate(() => (window as any).fixtureCalls.ClearAISession)).toEqual([['mock-session']]);
});

test('node readings fit beside the inspector and the list returns to the same row after narrowing', async ({ page }) => {
    await page.setViewportSize({width: 1280, height: 760});
    await launch(page, 'nodes', 'desktop', nodes);
    const list = page.locator('.inspection-list');
    const row = list.locator('tr[data-index]').first();
    await row.press('Enter');
    const grid = page.locator('.inspection-workspace');
    await expect(grid).toHaveAttribute('data-layout', 'side');
    const count = row.locator('.node-pod-count');
    await expect(count).toHaveText('2 / 74');
    const cpu = row.locator('td[data-field=cpu]').getByRole('img');
    const memory = row.locator('td[data-field=memory]').getByRole('img');
    await expect(cpu).toHaveAccessibleName(/CPU · Usage shown.*Usage: 47%.*Reserved: 60%.*Committed: 61%.*Node allocatable: 3.5 cores/);
    await expect(cpu.locator('small')).toHaveText('1.65c');
    await expect(cpu.locator(':scope > span')).toHaveText('47%');
    await expect(memory).toHaveAccessibleName(/Memory · Usage shown.*Usage: 7%.*Reserved: 29%.*Committed: 29%.*Node allocatable:/);
    await expect(memory.locator('small')).toHaveText('520MB');
    await expect(memory.locator(':scope > span')).toHaveText('7%');
    const commitment = grid.locator('summary').filter({ hasText: /Committed · CPU .* cores · Memory .* GB/ });
    await commitment.click();
    await expect(grid.getByText('The node list shows usage', { exact: false })).toBeVisible();
    await commitment.click();
    await expect.poll(() => row.evaluate(el =>
        el.querySelector('.node-pod-count')!.getBoundingClientRect().right <=
            el.querySelector('.sticky')!.getBoundingClientRect().left)).toBe(true);
    const table = page.locator('.node-capacity');
    await expect.poll(() => table.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await page.setViewportSize({width: 584, height: 690});
    await expect(grid).toHaveAttribute('data-layout', 'full');
    await grid.getByRole('button', {name: 'Back to Nodes'}).click();
    await expect(row).toBeFocused();
});

test('row actions keep focus in the open menu, scroll to the last action and return to the trigger', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 460 });
    await launch(page, 'pods');
    const trigger = page.getByRole('button', { name: 'Actions for example-pod', exact: true });
    await trigger.press('Enter');
    const menu = page.getByRole('group', { name: 'Actions for example-pod' });
    await expect(menu.getByRole('button').first()).toBeFocused();
    await page.keyboard.press('End');
    await expect(menu.getByRole('button').last()).toBeFocused();
    await expect.poll(() => menu.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('button').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.press('Space');
    await expect(menu.getByRole('button').first()).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(trigger).toBeFocused();
    await expect(menu).toHaveCount(0);
});

test('keyboard operators can sort, select a named row and switch inspector tabs independently', async ({ page, browserName }) => {
    await launch(page, 'pods');
    const grid = page.locator('.inspection-workspace');
    const name = grid.getByRole('button', { name: 'Sort by Name', exact: true });
    await name.press('Enter');
    const column = grid.locator('th[data-field=name]');
    await expect(column).toHaveAttribute('aria-sort', 'ascending');
    await name.press('Space');
    await expect(column).toHaveAttribute('aria-sort', 'descending');
    const check = grid.getByRole('checkbox', { name: 'Select default/example-pod' });
    await check.press('Space');
    await expect(check).toBeChecked();
    await check.press('Space');
    await expect(check).not.toBeChecked();
    const tablist = grid.getByRole('tablist', { name: 'Inspector tabs' });
    await expect(tablist).toHaveCount(0);
    for (const pod of ['example-pod', 'second-pod']) {
        await grid.locator('tr[data-index]').filter({ hasText: pod }).first().press('Enter');
    }
    const first = tablist.getByRole('tab', { name: /example-pod/ });
    const second = tablist.getByRole('tab', { name: /second-pod/ });
    await second.press('ArrowLeft');
    await expect(first).toBeFocused();
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await first.press('End');
    await expect(second).toHaveAttribute('aria-selected', 'true');
    await nextControl(page, browserName);
    await expect(grid.getByRole('button', { name: 'Close second-pod' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(second).toHaveCount(0);
    await expect(first).toBeFocused();
    await first.press('Delete');
    await expect(tablist).toHaveCount(0);
    await expect(grid.locator('tr[data-index]').filter({ hasText: 'second-pod' }).first()).toBeFocused();
});

test('automatic inspection gives a small laptop the full object with an optional lower dock', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await launch(page, 'pods');
    const grid = page.locator('.inspection-workspace');
    const row = grid.locator('tr[data-index]').filter({ hasText: 'example-pod' }).first();
    await row.press('Enter');
    await expect(grid).toHaveAttribute('data-layout', 'full');
    await expect(grid.getByRole('button', { name: 'Back to Pods' })).toBeVisible();
    await grid.getByRole('button', { name: 'Dock below list' }).click();
    await expect(grid).toHaveAttribute('data-layout', 'below');
    await expect(row).toBeVisible();
    await grid.getByRole('button', { name: 'Use automatic layout' }).click();
    await expect(grid).toHaveAttribute('data-layout', 'full');
    await page.setViewportSize({ width: 1920, height: 1080 });
    await expect(grid).toHaveAttribute('data-layout', 'side');
    await expect(row).toBeFocused();
    await expect(grid.getByRole('tab', { name: /example-pod/ })).toHaveCount(1);
});

test('scrolling navigation leaves row actions open until the table itself scrolls', async ({ page }) => {
    await launch(page, 'pods');
    const trigger = page.getByRole('button', { name: 'Actions for example-pod', exact: true });
    const menu = page.getByRole('group', { name: 'Actions for example-pod' });
    await trigger.click();
    await expect(menu.getByRole('button').first()).toBeFocused();
    await page.getByRole('navigation', { name: 'Resources and tools' }).dispatchEvent('scroll');
    await expect(menu.getByRole('button').first()).toBeFocused();
    await page.locator('.inspection-list').first().dispatchEvent('scroll');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

test('namespace picker supports keyboard filtering, matching selection and Escape without losing focus', async ({ page }) => {
    const scopes = ['default', 'team-a', 'team-b', 'other'].map(name => ({ metadata: { name, uid: name } }));
    await launch(page, 'pods', 'desktop', { ListNamespaces: scopes, ListNamespacesForContext: scopes });
    const picker = page.getByRole('button', { name: 'All Namespaces', exact: true });
    await picker.press('ArrowDown');
    const input = page.getByRole('textbox', { name: 'Search · Select Namespace' });
    await expect(input).toBeFocused();
    await input.fill('team');
    const options = page.getByRole('option');
    await expect(options).toHaveCount(2);
    await page.getByRole('checkbox', { name: 'Select all matching (2)' }).press('Space');
    await expect(page.getByRole('option', { selected: true })).toHaveCount(2);
    await input.press('ArrowDown');
    await expect(options.first()).toBeFocused();
    await page.keyboard.press('End');
    await expect(options.last()).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.getByRole('option', { selected: true })).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(input).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'team-a', exact: true })).toBeFocused();
});

test('topology rows clear two-line meters, wrapped namespaces and expanded pod grids', async ({ page }) => {
    const workers = ['worker-1', 'worker-2', 'worker-3'];
    const pods = Array.from({ length: 110 }, (_, i) => {
        const item = pod('api-' + i);
        item.metadata.namespace = 'production-namespace-' + i % 5;
        return item;
    });
    await launch(page, 'nodes', 'desktop', {
        ...nodes,
        ListNodes: workers.map(name => ({ ...node, metadata: { ...node.metadata, name, uid: name } })),
        ListPodsForNode: pods,
        GetLiveNodeMetrics: { ...nodes.GetLiveNodeMetrics, metrics: workers.map(name =>
            ({ ...nodes.GetLiveNodeMetrics.metrics[0], name, podCount: pods.length })) },
    });
    await page.getByTitle('Topology view').click();
    const cards = page.locator('.topology-card');
    await expect(cards).toHaveCount(3);
    await page.getByRole('button', { name: 'Actual size' }).click();
    const first = cards.first();
    await expect(first.locator('.resource-meter small')).toHaveText(['1.65c', '520MB']);
    await expect(first.locator('[data-ns-toggle]')).toHaveCount(5);
    const gap = () => cards.evaluateAll(els => els[2].getBoundingClientRect().top -
        Math.max(els[0].getBoundingClientRect().bottom, els[1].getBoundingClientRect().bottom));
    await expect.poll(gap).toBeGreaterThan(16);
    await first.getByRole('button', { name: /^\+\d+$/ }).click();
    await expect(first.locator('[data-pod-uid]')).toHaveCount(pods.length);
    await expect.poll(gap).toBeGreaterThan(16);
});

test('topology filters nodes and distinguishes unavailable pods from an empty node', async ({ page }) => {
    await launch(page, 'nodes', 'desktop', {
        ...nodes,
        ListPodsForNode: { __responses: [{ __fail: 'Pod list denied' }, nodes.ListPodsForNode] },
    });
    await page.getByTitle('Topology view').click();
    const card = page.locator('.topology-card');
    const retry = card.getByRole('button', { name: 'Pods unavailable · Retry' });
    await expect(retry).toHaveAttribute('title', /Pod list denied/);
    await expect(card).not.toContainText('0 pods');
    await retry.click();
    await expect(card).toContainText('2 pods');
    await expect(card).toContainText('Ready');
    await expect(card).toContainText('MemoryPressure');
    await expect(card).toContainText('eu-b');
    await expect(card.locator('.resource-meter small')).toHaveText(['1.65c', '520MB']);
    await expect(card.locator('.resource-meter > span')).toHaveText(['47%', '7%']);
    const reset = page.getByRole('button', { name: 'Actual size' });
    await reset.click();
    await expect(reset).toHaveText('100%');
    await page.locator('.react-flow__controls-fitview').click();
    const input = page.locator('.inspection-list input[type=text]').first();
    await input.fill('worker-missing');
    await expect(card).toHaveCount(0);
    await expect(page.getByText('No nodes match the current filters')).toBeVisible();
    await input.fill('');
    await expect(card).toHaveCount(1);
    await card.getByRole('button', { name: 'worker-1', exact: true }).click();
    await expect(page.locator('.object-title')).toContainText('worker-1');
    await page.getByTitle('List view').click();
    await expect(page.locator('.inspection-list tbody').getByText('worker-1')).toBeVisible();
});

test('topology offers keyboard and pointer pod actions with node-bound refusal and UID-checked eviction', async ({ page }) => {
    await launch(page, 'nodes', 'desktop', {
        ...nodes, GetPodEvictionInfo: { __responses: [
            { category: 'daemon', ownerKind: 'DaemonSet', ownerName: 'agent' },
            { category: 'reschedulable', ownerKind: 'Deployment', ownerName: 'worker' },
        ] },
        EvictPodWithUID: { __responses: [null] }, EvictPod: { __responses: [null] },
    });
    await page.getByTitle('Topology view').click();
    const square = page.locator('[data-pod-uid="uid-cpu-pod"]');
    await square.press('Shift+F10');
    const actions = page.getByRole('group', { name: 'Actions for cpu-pod' });
    await expect(actions.getByRole('button', { name: 'View details' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(square).toBeFocused();
    await square.click();
    await actions.getByRole('button', { name: 'Evict pod…' }).click();
    const review = page.getByRole('dialog');
    await expect(review).toContainText('DaemonSet/agent');
    await expect(review.getByRole('button')).toHaveCount(1);
    await review.getByRole('button', { name: 'Cancel' }).click();
    const second = page.locator('[data-pod-uid="uid-mem-pod"]');
    await second.click();
    await page.getByRole('button', { name: 'Evict pod…' }).click();
    await expect(review).toContainText('Deployment/worker');
    await expect(review).toContainText('example · default/mem-pod');
    await expect(review).toContainText('uid-mem-pod');
    await review.getByRole('button', { name: 'Evict', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).fixtureCalls.EvictPodWithUID))
        .toEqual([['default', 'mem-pod', 'uid-mem-pod']]);
    expect(await page.evaluate(() => (window as any).fixtureCalls.EvictPod)).toBeUndefined();
});

test('pod table reviews a standalone pod and warns when the selected UID was replaced', async ({ page }) => {
    await launch(page, 'pods', 'desktop', {
        ListPods: [pod('solo')], GetPodEvictionInfo: { category: 'killable' },
        EvictPodWithUID: { __responses: [{ __fail: 'Pod solo was replaced since it was selected' }] },
    });
    await page.getByRole('button', { name: 'Actions for solo', exact: true }).click();
    await page.getByRole('button', { name: 'Evict', exact: true }).click();
    const review = page.getByRole('dialog');
    await expect(review).toContainText('standalone pod has no controller');
    await expect(review).toContainText('example · default/solo');
    await review.getByRole('button', { name: 'Kill', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).fixtureCalls.EvictPodWithUID))
        .toEqual([['default', 'solo', 'uid-solo']]);
    await expect(page.getByText(/solo was replaced since it was selected/).first()).toBeVisible();
});

test('irregular history uses one UTC axis for guides, event timestamps, hover and drag zoom', async ({ page }) => {
    await page.setViewportSize({ width: 1620, height: 980 });
    const series = { container: 'app', cpu: [sample(10, 0), sample(25, 1), sample(51, 4), sample(1100, 10)],
        memory: [sample(15000000, 1), sample(31000000, 9)] };
    await launch(page, 'pods', 'desktop', {
        ListPods: [pod('irregular')],
        GetMetricsEventMarkers: [{ timestamp: t0 + 3 * 60000, severity: 'warning', reason: 'Readiness failed', message: 'Probe' }],
        ReadMetricsHistory: { __responses: [{ pod: { containers: [series] } }] },
    });
    await page.locator('.inspection-list tbody tr').first().click();
    await page.locator('.object-tabs').getByText('Metrics', { exact: true }).click();
    const pair = page.locator('.metric-pair').first();
    await expect(pair.getByText('1.10 cores').first()).toBeVisible();
    await pair.getByRole('button', { name: 'Previous sample' }).click();
    await expect(pair.locator('time')).toHaveText(/12:09:00 UTC/);
    await expect(pair.locator('.metric-current').first()).toContainText('No sample');
    await page.evaluate(() => { document.body.style.zoom = '1.15'; });
    const charts = pair.locator('.metric-graph');
    await expect(charts).toHaveCount(2);
    await expect.poll(() => charts.evaluateAll(items => items.map(item => {
        const svg = item.querySelector('svg')!;
        const width = svg.viewBox.baseVal.width;
        const cursor = Number(svg.querySelector('.metric-hairline')?.getAttribute('x1'));
        const event = Number(svg.querySelector('polygon')?.getAttribute('points')?.split(',')[0]);
        const portion = (x: number) => Math.round(100 * (x - 70) / (width - 86));
        return [portion(cursor), portion(event)];
    }))).toEqual([[90, 30], [90, 30]]);
    const cpu = charts.first();
    await expect(cpu).toContainText('12:00');
    await expect(cpu).toContainText('12:10');
    const request = pair.locator('.metric-plot').first().getByRole('button', { name: 'Request', exact: true });
    await request.click();
    await expect(request).toHaveAttribute('aria-pressed', 'false');
    await cpu.scrollIntoViewIfNeeded();
    const graph = await cpu.locator('svg').evaluate(svg => {
        const rect = svg.getBoundingClientRect();
        const scale = rect.width / (svg as SVGSVGElement).viewBox.baseVal.width;
        return { x: rect.left + 70 * scale, y: rect.top + rect.height / 2, width: rect.width - 86 * scale };
    });
    const move = (fraction: number) => page.mouse.move(graph.x + graph.width * fraction, graph.y);
    await move(.4);
    await expect(cpu.getByRole('tooltip')).toContainText('12:04:00 UTC');
    await expect(cpu.getByRole('tooltip')).toContainText('51.0m');
    await move(.1);
    await page.mouse.down();
    await move(.99);
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => {
        const calls = (window as any).fixtureCalls.ReadMetricsHistory;
        const request = calls[calls.length - 1][0];
        return [request.startMs, request.endMs];
    })).toEqual([t0 + 60000, t0 + 10 * 60000]);
    await expect(page.getByRole('button', { name: 'Reset zoom' })).toBeVisible();
});

test('pod network history reads sparse rates by time, preserves drops and keeps an exceeded request visible', async ({ page }) => {
    await launch(page, 'pods', 'desktop', { ListPods: [pod('traffic')], GetMetricsEventMarkers: [], ReadMetricsHistory: {
        pod: {
            containers: [{ container: 'app', cpu: [sample(1220, 0), sample(1700, 2)], memory: [sample(23000000, 0)] }],
            network: {
                receiveBytes: [sample(45000, 2), sample(12000, 0)], transmitBytes: [sample(18400, 1)],
                receivePackets: [sample(30, 0), sample(120, 2)], transmitPackets: [sample(98, 2)],
                receiveDropped: [sample(1, 0), sample(.25, 2)], transmitDropped: [sample(0, 2)],
            },
        },
    } });
    await page.locator('.inspection-list tbody tr').first().click();
    await page.locator('.object-tabs').getByText('Metrics', { exact: true }).click();
    const cpu = page.locator('.metric-pair .metric-graph').first();
    await expect(cpu.locator('line.stroke-orange-500')).toHaveCount(1);
    const net = page.getByRole('region', { name: 'Network history' });
    const readings = net.locator('.metric-extra-readings');
    await expect(readings).toContainText('RX 45.0 KB/s');
    await expect(readings).toContainText('TX —');
    const slider = net.getByRole('slider');
    await slider.press('ArrowLeft');
    await expect(net.locator('time')).toContainText('12:01:00 UTC');
    await expect(readings).toContainText('RX —');
    await expect(readings).toContainText('TX 18.4 KB/s');
    await slider.press('Home');
    await expect(slider).toHaveAttribute('aria-valuetext', /12:00:00 UTC.*RX 12.0 KB/);
    await net.getByRole('button', { name: 'Packets' }).click();
    await expect(readings).toContainText('RX 120/s');
    await expect(readings).toContainText('TX 98/s');
    await expect(readings).toContainText('RX dropped 0.25/s');
    await expect(readings).toContainText('TX dropped 0/s');
    await expect(net.locator('g[data-signal=dropped]')).toHaveCount(2);
});

test('node network history supports packet-only samples, capacity and scheduling guides', async ({ page }) => {
    await launch(page, 'nodes', 'desktop', { ...nodes, ReadMetricsHistory: {
        node: {
            cpu: { usage: [sample(1, 0), sample(1.4, 2)], allocatable: [sample(3.5, 0), sample(3.5, 2)],
                reserved: [sample(1.6, 0), sample(1.7, 1)], committed: [sample(2.4, 1), sample(2.8, 2)] },
            memory: { usage: [sample(134000000, 2)] },
            pods: { running: [sample(30, 0), sample(47, 2)], capacity: [sample(74, 0), sample(74, 1), sample(74, 2)] },
            network: { receivePackets: [sample(4096, 2)], receiveDropped: [sample(.006, 2)] },
        },
    } });
    await page.locator('.inspection-list tbody tr').first().click();
    await page.locator('.object-tabs').getByText('Metrics', { exact: true }).click();
    const reserved = page.getByRole('button', { name: 'Reserved', exact: true });
    await expect(reserved).toHaveAttribute('aria-pressed', 'false');
    await reserved.click();
    await expect(reserved).toHaveAttribute('aria-pressed', 'true');
    const committed = page.getByRole('button', { name: 'Committed', exact: true });
    await committed.click();
    await expect(committed).toHaveAttribute('aria-pressed', 'false');
    const counts = page.getByRole('region', { name: 'Pods history' });
    await expect(counts).toContainText('Running 47');
    await counts.getByRole('slider').press('ArrowLeft');
    await expect(counts).toContainText('Running —');
    await expect(counts).toContainText('Capacity 74');
    const net = page.getByRole('region', { name: 'Network history' });
    await expect(net.getByRole('button', { name: 'Bytes' })).toBeDisabled();
    await expect(net.getByRole('button', { name: 'Packets' })).toHaveAttribute('aria-pressed', 'true');
    await expect(net).toContainText('RX 4.1K/s');
    await expect(net).toContainText('RX dropped <0.01/s');
});

test('pod network history remains available when container readings are missing', async ({ page }) => {
    await launch(page, 'pods', 'desktop', { ListPods: [pod('traffic')], GetMetricsEventMarkers: [], ReadMetricsHistory: {
        pod: { containers: [], network: { transmitDropped: [sample(0, 1)] } },
    } });
    await page.locator('.inspection-list tbody tr').first().click();
    await page.locator('.object-tabs').getByText('Metrics', { exact: true }).click();
    await expect(page.getByText('No container metrics available', { exact: false })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Network history' })).toContainText('TX dropped 0/s');
});

test('deployment supplemental charts retain restart and running pod histories alongside resource limits', async ({ page }) => {
    await launch(page, 'deployments', 'desktop', { ...rollout, GetMetricsEventMarkers: [], ReadMetricsHistory: {
        controller: {
            cpu: { usage: [sample(2300, 1)], limit: [sample(2000, 0)] }, memory: { usage: [sample(3400000000, 1)] },
            pods: { running: [sample(2, 1)] }, restarts: [sample(1, 1), sample(0, 0)],
            network: { transmitBytes: [sample(500, 0)] },
        },
    } });
    await page.locator('.inspection-list tbody tr').first().click();
    await page.locator('.object-tabs').getByText('Metrics', { exact: true }).click();
    await expect(page.locator('.metric-pair')).toContainText('2.30 cores');
    await page.getByRole('button', { name: 'Limit', exact: true }).click();
    await expect(page.locator('.metric-graph line.stroke-red-500')).toHaveCount(1);
    await expect(page.getByRole('region', { name: 'Running Pods history' })).toContainText('Running Pods 2');
    const restarts = page.getByRole('region', { name: 'Total Restarts history' });
    await expect(restarts).toContainText('Total Restarts 1');
    await restarts.getByRole('slider').press('Home');
    await expect(restarts).toContainText('Total Restarts 0');
    await expect(page.getByRole('region', { name: 'Network history' })).toContainText('TX 500 B/s');
});

test('namespace supplemental charts show the observed count and keep unreported traffic distinct from zero', async ({ page }) => {
    await launch(page, 'namespaces', 'desktop', { ListNamespaces: [namespaceData], GetMetricsEventMarkers: [], ReadMetricsHistory: {
        namespace: { cpu: [sample(4300, 0)], memory: [sample(50000000, 0)], podCount: [sample(0, 0), sample(7, 1)] },
    } });
    await page.locator('.inspection-list tbody tr').first().click();
    await page.locator('.object-tabs').getByText('Metrics', { exact: true }).click();
    await expect(page.locator('.metric-pair')).toContainText('4.30 cores');
    const count = page.getByRole('region', { name: 'Pod Count history' });
    await expect(count).toContainText('Pod Count 7');
    await count.getByRole('slider').press('ArrowDown');
    await expect(count).toContainText('Pod Count 0');
    await expect(page.getByRole('region', { name: 'Network history' })).toContainText('No data available');
});

test('wide tables keep the leading resource name in view and release it in narrow panes', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 760 });
    await launch(page, 'pods', 'desktop', { ListPods: [pod('scroll-reference')] });
    const list = page.locator('.inspection-list');
    const row = list.locator('tbody tr').filter({ hasText: 'scroll-reference' });
    await row.press('Enter');
    const scroller = list.locator('[data-virtuoso-scroller]');
    const name = row.locator('td[data-field=name]');
    const header = list.locator('th[data-field=name]');
    await expect.poll(() => scroller.evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(580);
    await scroller.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBeGreaterThan(100);
    const x = await scroller.evaluate(el => el.getBoundingClientRect().x);
    await expect.poll(() => name.evaluate(el => el.getBoundingClientRect().x)).toBeCloseTo(x, 0);
    await expect.poll(() => header.evaluate(el => el.getBoundingClientRect().x)).toBeCloseTo(x, 0);
    await expect(name).toHaveText('scroll-reference');
    const namespace = row.getByTitle('Filter to namespace: default');
    await namespace.focus();
    await expect.poll(() => namespace.evaluate(el => {
        const { left, top, height } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(left + 2, top + height / 2));
    })).toBe(true);
    await page.getByRole('button', { name: 'Dock below list' }).click();
    await page.setViewportSize({ width: 530, height: 710 });
    await page.getByRole('button', { name: 'Back to Pods' }).click();
    await expect.poll(() => scroller.evaluate(el => el.clientWidth)).toBeLessThan(580);
    await scroller.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await expect.poll(() => name.evaluate(el => el.getBoundingClientRect().right)).toBeLessThan(0);
    await expect(row.locator('td.sticky')).toBeInViewport();
});

test('meter breakdown fits the split view and supports pointer, keyboard and Escape', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 760 });
    await launch(page, 'nodes', 'desktop', nodes);
    const row = page.locator('.inspection-list tr[data-index]').first();
    await row.press('Enter');
    const grid = page.locator('.inspection-workspace');
    await expect(grid).toHaveAttribute('data-layout', 'side');
    const cpu = row.locator('td[data-field=cpu]').getByRole('img');
    const memory = row.locator('td[data-field=memory]').getByRole('img');
    await expect(cpu).not.toHaveAttribute('title');
    const tooltip = page.locator('.resource-meter-tooltip');
    await cpu.hover();
    await expect(tooltip).toBeVisible();
    await expect(tooltip.locator('.meter-readings > div')).toHaveCount(3);
    await expect(tooltip).toContainText('Committed');
    await expect(tooltip).toContainText('3.5 cores');
    await expect(tooltip).toBeInViewport({ ratio: 0.99 });
    await page.keyboard.press('Escape');
    await expect(tooltip).toBeHidden();
    await expect(grid).toHaveAttribute('data-layout', 'side');
    await page.mouse.move(0, 0);
    await page.keyboard.press('Tab');
    await memory.focus();
    await expect(tooltip.locator('.meter-heading')).toContainText('Memory');
    await cpu.hover();
    await expect(tooltip.locator('.meter-heading').first()).toContainText('CPU');
    await expect(tooltip).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(tooltip).toBeHidden();
    await expect(memory).toBeFocused();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('zoom:apply', { detail: 1.2 })));
    await expect.poll(() => page.evaluate(() => parseFloat(document.body.style.zoom))).toBeCloseTo(1.2);
    await expect(grid).toHaveAttribute('data-layout', 'full');
    await grid.getByRole('button', { name: 'Back to Nodes' }).click();
    await cpu.hover();
    await expect(tooltip).toBeInViewport({ ratio: 0.99 });
    await expect.poll(async () => {
        const anchor = await cpu.boundingBox(), bubble = await tooltip.boundingBox();
        return !!(anchor && bubble && (anchor.y > bubble.y + bubble.height || bubble.y > anchor.y + anchor.height));
    }).toBe(true);
    // A full inspector keeps the hidden list mounted. Portal content must not
    // linger above the details, even when the pointer stays over the meter.
    await cpu.click();
    await expect(grid).toHaveAttribute('data-layout', 'full');
    await expect(tooltip).toBeHidden();
    await grid.getByRole('button', { name: 'Back to Nodes' }).click();
    await cpu.hover();
    await expect(tooltip).toBeVisible();
    await row.press('Enter');
    await expect(grid).toHaveAttribute('data-layout', 'full');
    await expect(tooltip).toBeHidden();
});

test('zoomed column filters follow their heading and dropdowns keep their chevrons', async ({ page }) => {
    await launch(page, 'nodes', 'desktop', nodes);
    const button = page.getByRole('button', { name: 'Filter by CPU', exact: true });
    const menu = page.getByRole('group', { name: 'Filter by CPU', exact: true });
    await expect(button).toBeVisible();
    for (const [w, h, zoom] of [[1040, 640, 0.8], [920, 610, 1.25]]) {
        await sizeWorkspace(page, w, h, zoom);
        await button.click();
        await expectReachable(menu);
        await expect.poll(async () => {
            const anchor = (await button.boundingBox())!;
            const box = (await menu.boundingBox())!;
            return Math.abs(box.y - anchor.y - anchor.height - 4);
        }).toBeLessThan(2);
        await expect(menu.locator('select').first()).not.toHaveCSS('background-image', 'none');
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
    }
});

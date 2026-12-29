import { expect, test, type Page } from '@playwright/test';
import { launch } from './bridge';

const meta = (name: string, namespace = 'default') => ({ name, namespace, uid: name + '-uid', resourceVersion: '12', creationTimestamp: '2026-05-01T00:00:00Z' });
const clickRow = async (page: Page, name: string) => {
    await page.locator('.inspection-list tbody tr').filter({ hasText: name }).first().click();
};

const release = { name: 'orders-release', namespace: 'default', revision: 3, status: 'failed', chart: 'orders', chartVersion: '1.2.0' };
const previous = { ...release, revision: 2, status: 'deployed', chartVersion: '1.1.0' };
const manifest = (replicas: number) => JSON.stringify({ kind: 'Deployment', metadata: { name: 'orders' }, spec: { replicas } });
const secret = JSON.stringify({ kind: 'Secret', metadata: { name: 'db' }, stringData: { password: 'never-render' } });
const hook = JSON.stringify({ kind: 'Job', metadata: { name: 'upgrade-db', annotations: { 'helm.sh/hook': 'pre-upgrade' } } });
const current = { ...release, manifest: [manifest(2), secret].join('\n---\n'), hooks: hook, values: { replicas: 2 }, notes: 'Current notes' };
const stable = { ...previous, manifest: manifest(1), values: { replicas: 1 }, notes: 'Old notes' };
const fixtures = {
    ListHelmReleases: [release], GetHelmReleaseHistory: [previous, release],
    ListDeployments: [{ metadata: { ...meta('orders'), annotations: { 'meta.helm.sh/release-name': release.name } },
        spec: { replicas: 2 }, status: { readyReplicas: 1 } }],
    ListStatefulSets: [], ListDaemonSets: [], ListJobs: { __fail: 'forbidden' },
};

test('Helm and live health remain distinct when some workloads cannot be read', async ({ page }) => {
    await launch(page, 'helmreleases', 'desktop', { ...fixtures, ListHelmReleases: [previous] });
    await page.getByRole('button', { name: 'Check workloads' }).click();
    const table = page.locator('.inspection-list tbody');
    await expect(table).toContainText('deployed');
    await expect(table).toContainText('1 need attention · partial');
    await clickRow(page, release.name);
    await expect(page.getByRole('table', { name: 'Live workloads' })).toContainText('1 / 2');
    await expect(page.getByText(/Job access denied/)).toBeVisible();
});

test('failed revision compares its predecessor and rollback remains an explicit confirmation', async ({ page }) => {
    await launch(page, 'helmreleases', 'desktop', {
        ...fixtures, GetHelmReleaseRevision: { __responses: [current, stable, stable, current] }, RollbackHelmRelease: { __responses: [null] },
    });
    await clickRow(page, release.name);
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await expect(page.getByText('Compare · #2 → #3')).toBeVisible();
    await expect(page.getByText('Hooks · 1')).toBeVisible();
    await page.getByRole('button', { name: 'Manifest', exact: true }).click();
    await expect(page.locator('.helm-artifact')).toContainText('masked');
    await expect(page.locator('body')).not.toContainText('never-render');
    await page.locator('.helm-revisions nav').getByText(/#2/).click();
    await page.getByRole('button', { name: 'Notes', exact: true }).click();
    await expect(page.getByText('Old notes')).toBeVisible();
    await page.getByRole('button', { name: 'Rollback preview' }).click();
    await expect(page.getByText('Removals · 1')).toBeVisible();
    await page.getByRole('button', { name: /Roll back to #2/ }).click();
    await expect(page.getByText('Rollback to Revision 2?')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await page.evaluate(() => (window as any).fixtureCalls.RollbackHelmRelease)).toBeUndefined();
});

test('upgrade compares retained values with defaults then previews removals without writing', async ({ page }) => {
    const source = { repoName: 'stable', repoUrl: 'https://charts.example', chartName: 'orders', versions: [{ version: '1.3.0' }] };
    await launch(page, 'helmreleases', 'desktop', {
        ...fixtures, ListChartSources: [{ name: 'stable' }], SearchChartInSource: { found: true, source },
        GetHelmChartDefaults: { replicas: 4 }, GetHelmReleaseValues: { replicas: 2 },
        HelmDryRunUpgrade: { __responses: [{ currentManifest: current.manifest, proposedManifest: [manifest(4), hook].join('\n---\n') }] },
        HelmTemplateRelease: { manifests: current.manifest }, UpgradeHelmRelease: { __responses: [null] },
    });
    await expect(page.locator('.inspection-list tbody')).toContainText('orders-release');
    await page.getByLabel('Actions for orders-release').click();
    await page.getByRole('button', { name: 'Upgrade', exact: true }).click();
    await page.getByText(/Compare overrides and/).click();
    await expect(page.getByRole('table', { name: 'Changed fields' })).toContainText('replicas');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    const preview = page.getByRole('dialog', { name: 'Preview changes' });
    await expect(preview.getByText('Removals · 1')).toBeVisible();
    await expect(preview.getByText('Hooks · 1')).toBeVisible();
    await preview.getByText('Secret · default/db').click();
    await expect(preview).toContainText('masked');
    await expect(preview).not.toContainText('never-render');
    await preview.getByText('Template', { exact: true }).click();
    await expect(preview.getByText('Rendered · 2')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    const calls = await page.evaluate(() => (window as any).fixtureCalls);
    expect(calls.HelmDryRunUpgrade[0][2]).toMatchObject({ reuseValues: true, version: '1.3.0' });
    expect(calls.UpgradeHelmRelease).toBeUndefined();
});

const sources = {
    ListHelmRepositories: [{ name: 'stable', url: 'https://charts.example.org', authentication: 'No account', indexAt: '2026-05-01T00:00:00Z', priority: 20 }],
    ListOCIRegistries: [{ url: 'registry.example.org', authenticated: false, priority: 100 }],
};

test('cached versions stay searchable during an individual chart source outage', async ({ page }) => {
    await launch(page, 'helmrepos', 'desktop', { ...sources,
        GetHelmCachedCharts: { charts: { api: ['1.2.0', '1.1.1'], db: ['4.2.1'] } },
        UpdateHelmRepository: { __responses: [{ __fail: 'index is offline' }, null] },
    });
    await clickRow(page, 'stable');
    const versions = page.getByRole('table', { name: 'Cached versions' });
    await expect(versions).toContainText('4.2.1');
    await page.getByRole('button', { name: 'Update index' }).click();
    await expect(page.getByText('Refresh failed · index is offline')).toBeVisible();
    await expect(page.locator('.inspection-list tbody')).toContainText('Failed · retry');
    await page.getByLabel('Find a chart or version').fill('1.1');
    await expect(versions).toContainText('1.1.1');
    await expect(versions).not.toContainText('4.2.1');
    await page.getByRole('button', { name: 'Retry update' }).click();
    await expect(page.getByRole('button', { name: 'Update index' })).toBeVisible();
    await expect(page.getByLabel('Find a chart or version')).toHaveValue('1.1');
    await expect(page.locator('.inspection-list tbody')).not.toContainText('Failed · retry');
});

test('adding an index previews host and sample charts before normalizing and saving', async ({ page }) => {
    await launch(page, 'helmrepos', 'desktop', { ...sources, PreviewHelmIndex: {
        host: 'charts.example.org', state: 'Readable', charts: { web: ['3.2.0'] }, count: 12,
    }, AddHelmRepository: { __responses: [null] } });
    await page.getByRole('button', { name: 'Add source' }).click();
    await page.getByLabel('Source address').fill('https://charts.example.org/main/index.yaml');
    await page.getByRole('button', { name: 'Preview index' }).click();
    await expect(page.getByText('web · 3.2.0')).toBeVisible();
    await page.getByLabel('Repository name').fill('charts');
    await page.getByRole('button', { name: 'Add repository' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).fixtureCalls.AddHelmRepository)).toEqual([['charts', 'https://charts.example.org/main', 100]]);
});

test('OCI repository access test never saves the account and clears it on host change', async ({ page }) => {
    await launch(page, 'helmrepos', 'desktop', { ...sources, PreviewOCIRepository: { charts: { 'team/api': ['2.7.1'] } },
        LoginOCIRegistry: { __responses: [null] } });
    await page.getByRole('button', { name: 'Add source' }).click();
    await page.getByLabel('Source address').fill('oci://registry.example.org/team/api');
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Account').fill('operator');
    await dialog.getByLabel('Password or token').fill('fixture');
    await expect(dialog.getByLabel('Password or token')).toHaveAttribute('type', 'password');
    await dialog.getByLabel('Credential storage').selectOption('test');
    await dialog.getByRole('button', { name: 'Test access' }).click();
    await expect(dialog.getByText(/Readable tags · 2.7.1/)).toBeVisible();
    await dialog.getByLabel('Source address').fill('oci://other.example.org/team/api');
    await expect(dialog.getByLabel('Password or token')).toHaveValue('');
    await expect(dialog.getByText(/Readable tags/)).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).fixtureCalls?.LoginOCIRegistry)).toBeUndefined();
});

async function openDraft(page: Page, overrides: Record<string, unknown> = {}) {
    const source = { repoName: 'stable', repoUrl: 'https://charts.example', chartName: 'orders', versions: [{ version: '1.3.0' }] };
    await launch(page, 'helmreleases', 'desktop', {
        ...fixtures, ListChartSources: [{ name: 'stable' }], SearchChartInSource: { found: true, source },
        GetHelmReleaseValues: { replicas: 2 }, GetHelmReleaseAllValues: { replicas: 7 },
        HelmDryRunUpgrade: { __responses: [{ currentManifest: current.manifest, proposedManifest: manifest(5) }] },
        UpgradeHelmRelease: { __responses: [null] }, ...overrides,
    });
    await page.getByLabel('Actions for orders-release').click();
    await page.getByRole('button', { name: 'Upgrade', exact: true }).click();
    await page.getByRole('button', { name: /Adjust Values/ }).click();
    return page.getByRole('button', { name: 'Upgrade', exact: true });
}

const editValues = async (page: Page, value: string) => {
    await page.evaluate(value => (window as any).monaco.editor.getModels()
        .find((model: any) => model.getValue().includes('replicas')).setValue(value), value);
};

test('preflight follows the exact Helm draft through source changes, collapse, preview and upgrade', async ({ page }) => {
    const upgrade = await openDraft(page);
    await page.evaluate(() => {
        (window as any).kubikles.app.HelmValidateValues = (opts: any) =>
            opts.values.replicas === 0 ? [{ path: 'replicas', message: 'must be positive' }] : [];
    });
    const editor = page.locator('.monaco-editor .view-lines').first();
    const fold = page.getByRole('button', { name: /Adjust Values/ });
    await expect(editor).toContainText('replicas');
    await editValues(page, 'replicas: 0\n');
    await expect(upgrade).toBeDisabled();
    await expect(page.getByText(/must be positive/)).toBeVisible();
    await expect(upgrade).toBeDisabled();
    await page.getByRole('button', { name: 'Use Helm checks only' }).click();
    await expect(upgrade).toBeEnabled();
    await editValues(page, 'replicas: 5\n');
    await expect(upgrade).toBeDisabled();
    await expect(page.getByText('Preflight waived for this draft')).toHaveCount(0);
    await page.getByLabel('User values only').uncheck();
    await expect(editor).toContainText('7');
    await editValues(page, 'replicas: 8\n');
    await page.getByLabel('User values only').check();
    await expect(editor).toContainText('5');
    await fold.click();
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(fold).toContainText('User draft included');
    await expect(upgrade).toBeEnabled();
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    const preview = page.getByRole('dialog', { name: 'Preview changes' });
    await expect(preview.getByText('Removals · 1')).toBeVisible();
    await preview.getByRole('button', { name: 'Close' }).click();
    const args = await page.evaluate(() => (window as any).fixtureCalls.HelmDryRunUpgrade[0]);
    expect(args[2]).toMatchObject({ values: { replicas: 5 }, reuseValues: false });
    expect(await page.evaluate(() => (window as any).fixtureCalls.UpgradeHelmRelease)).toBeUndefined();
    await upgrade.click();
    expect(await page.evaluate(() => (window as any).fixtureCalls.UpgradeHelmRelease)).toEqual([args]);
});

test('a failed values read can retry and an unavailable preflight never silently clears a Helm draft', async ({ page }) => {
    const upgrade = await openDraft(page, {
        GetHelmReleaseValues: { __responses: [{ __fail: 'read denied' }, { replicas: 2 }] },
        HelmValidateValues: { __fail: 'unavailable' },
    });
    const preview = page.getByRole('button', { name: 'Preview', exact: true });
    await expect(page.getByText(/read denied/)).toBeVisible();
    await expect(upgrade).toBeDisabled();
    await expect(preview).toBeDisabled();
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.locator('.monaco-editor .view-lines').first()).toContainText('replicas');
    await editValues(page, '[replicas]\n');
    await expect(page.getByText('Enter a valid values mapping.')).toBeVisible();
    await expect(preview).toBeDisabled();
    await editValues(page, 'replicas: 5\n');
    await expect(page.getByText('Schema validation unavailable')).toBeVisible();
    await expect(upgrade).toBeDisabled();
    await expect(preview).toBeEnabled();
    await page.getByLabel('Use adjusted values in preview and upgrade').uncheck();
    await expect(upgrade).toBeEnabled();
    await expect(page.getByRole('checkbox', { name: /Reuse Values/ })).toBeChecked();
    await preview.click();
    const dialog = page.getByRole('dialog', { name: 'Preview changes' });
    await expect(dialog.getByText('Removals · 1')).toBeVisible();
    const opts = await page.evaluate(() => (window as any).fixtureCalls.HelmDryRunUpgrade[0][2]);
    expect(opts).toMatchObject({ reuseValues: true, values: {} });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await page.getByLabel('Use adjusted values in preview and upgrade').check();
    await expect(page.locator('.monaco-editor .view-lines').first()).toContainText('5');
    await expect(upgrade).toBeDisabled();
});

test('late automatic discovery cannot replace the reviewed manual Helm source', async ({ page }) => {
    await launch(page, 'helmreleases', 'desktop', {
        ...fixtures, ListChartSources: [{ name: 'slow', priority: 10 }, { name: 'manual', priority: 20 }],
        HelmDryRunUpgrade: { __responses: [{ currentManifest: current.manifest, proposedManifest: manifest(4) }] },
    });
    await expect(page.getByLabel('Actions for orders-release')).toBeVisible();
    await page.evaluate(() => {
        const host = window as any;
        host.kubikles.app.SearchChartInSource = (name: string) => {
            const result = { found: true, source: {
                repoName: name, repoUrl: 'https://' + name + '.example', chartName: 'orders',
                versions: [{ version: name === 'slow' ? '9.0.0' : '1.3.0' }],
            } };
            if (name === 'slow') return new Promise(resolve => { host.finishProbe = () => resolve(result); });
            return result;
        };
    });
    await page.getByLabel('Actions for orders-release').click();
    await page.getByRole('button', { name: 'Upgrade', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Upgrade orders-release' });
    await expect(dialog.getByText(/Searching: slow/)).toBeVisible();
    await dialog.getByText('Manual Mode').click();
    await dialog.getByText('Select source...').click();
    const filter = dialog.getByRole('textbox', { name: 'Search · Select source' });
    await filter.fill('manual');
    await filter.press('ArrowDown');
    await expect(dialog.getByRole('option', { name: /manual/ })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog.getByRole('button', { name: 'Select source...' })).toBeFocused();
    await page.keyboard.press('Enter');
    await filter.fill('manual');
    await filter.press('Enter');
    await expect(dialog.getByText('https://manual.example')).toBeVisible();
    await page.evaluate(() => (window as any).finishProbe());
    await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
    const preview = page.getByRole('dialog', { name: 'Preview changes' });
    await expect(preview.getByText('Removals · 1')).toBeVisible();
    const opts = await page.evaluate(() => (window as any).fixtureCalls.HelmDryRunUpgrade[0][2]);
    expect(opts).toMatchObject({ version: '1.3.0', repoName: 'manual' });
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
});

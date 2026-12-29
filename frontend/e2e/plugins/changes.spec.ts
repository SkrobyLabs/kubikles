import { expect, test, type Page } from '@playwright/test';
import { launch } from './bridge';

const meta = (name: string, namespace = 'default') => ({ name, namespace, uid: name + '-uid', resourceVersion: '12', creationTimestamp: '2026-05-01T00:00:00Z' });
const clickRow = async (page: Page, name: string) => {
    await page.locator('.inspection-list tbody tr').filter({ hasText: name }).first().click();
};


test('creation keeps the edited destination, links dry-run errors and preserves the rejected draft', async ({ page }) => {
    await launch(page, 'deployments', 'desktop', {
        CheckManifest: { __responses: [[{ field: 'spec.template.spec.containers[0].image', message: 'Image required' }], []] },
        CreateResourceYAML: { __responses: [{ __fail: 'already exists' }, null] },
    });
    await expect(page.locator('.inspection-list')).toBeVisible();
    await page.keyboard.press('Control+Shift+p');
    const input = page.getByRole('combobox', { name: 'Search commands and resources' });
    await input.fill('Create resource');
    await input.press('Enter');
    const modal = page.getByRole('dialog', { name: 'Create resource' });
    await expect(modal.locator('.monaco-editor .view-lines').first()).toContainText('Deployment');
    await modal.getByLabel('Resource name').fill('shop.a');
    await modal.getByLabel('Destination namespace').fill('orders');
    await expect(modal.locator('.draft-target')).toContainText('example / orders / Deployment / shop.a');
    await modal.getByText('Server dry run', { exact: true }).click();
    await modal.getByRole('button', { name: /Line 18 .*Image required/ }).click();
    await modal.getByText('Server dry run', { exact: true }).click();
    await expect(modal.getByText('Server dry run passed')).toBeVisible();
    await modal.getByLabel('Resource name').fill('z');
    await expect(modal.getByText('Server dry run passed')).toHaveCount(0);
    await modal.getByText('Review creation').click();
    await expect(modal.getByLabel('Resource name')).toBeDisabled();
    await expect(modal.locator('.draft-target')).toContainText('example / orders / Deployment / z');
    await modal.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(modal.getByText(/already exists/)).toBeVisible();
    await expect(modal.getByLabel('Destination namespace')).toHaveValue('orders');
    await modal.getByLabel('Resource name').fill('z.b');
    await modal.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+Enter');
    await modal.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(modal).toHaveCount(0);
    const calls = await page.evaluate(() => (window as any).fixtureCalls.CreateResourceYAML);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(['example', expect.stringContaining('name: z.b')]);
    expect(calls[1][1]).toContain('namespace: orders');
});

test('bulk review excludes denied and replaced pods, then retries only the failed UID', async ({ page }) => {
    const pods = ['a-api','b-job','c-cache','d-db'].map(name => ({
        metadata: meta(name), spec: { containers: [{ name: 'main' }] }, status: { phase: 'Running' },
    }));
    await launch(page, 'pods', 'desktop', { ListPods: pods,
        CheckBulkTarget: { __responses: ['', '', { __fail: 'access denied' }, { __fail: 'Pod was replaced since it was selected' }, ''] },
        ApplyBulkTarget: { __responses: [null, { __fail: 'API timeout' }, null] },
    });
    await expect(page.locator('.inspection-list tbody tr')).toHaveCount(4);
    await page.locator('.inspection-list thead input[type=checkbox]').check();
    await page.getByTitle('Delete selected resources').click();
    const dialog = page.getByRole('dialog', { name: 'Bulk action' });
    await expect(dialog).toContainText('2 excluded');
    await expect(dialog.getByLabel('Include default/d-db')).toBeDisabled();
    await expect(dialog.getByLabel('Include default/c-cache')).toBeDisabled();
    await expect(dialog.getByText('b-job-uid')).toBeVisible();
    await dialog.getByRole('button', { name: 'Review 2' }).click();
    await expect(dialog).toContainText('Permanent deletion');
    await expect(dialog.getByText('d-db-uid')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Delete 2' }).click();
    await expect(dialog).toContainText('API timeout');
    await dialog.getByRole('button', { name: 'Review failed (1)' }).click();
    await dialog.getByRole('button', { name: 'Review 1' }).click();
    await dialog.getByRole('button', { name: 'Delete 1' }).click();
    await expect(dialog).toContainText('2 succeeded · 0 failed');
    await expect(dialog).toContainText('API timeout');
    const calls = await page.evaluate(() => (window as any).fixtureCalls.ApplyBulkTarget.map(([t]: any[]) => [t.context,t.uid,t.action]));
    expect(calls).toEqual(['a-api-uid','b-job-uid','b-job-uid'].map(uid => ['example',uid,'delete']));
});

test('unverified access is opt-in and backup cancellation locks the confirmation', async ({ page }) => {
    const data = ['a-api','b-db'].map(name => ({ metadata: meta(name), data: { config: 'sample' } }));
    await launch(page, 'configmaps', 'desktop', {
        ListConfigMaps: data, CheckBulkTarget: { __responses: ['Access review unavailable', ''] },
        SaveYamlBackup: { __responses: [null] }, ApplyBulkTarget: { __responses: [null] },
    });
    await expect(page.locator('.inspection-list tbody tr')).toHaveCount(2);
    await page.evaluate(() => {
        const w = window as any;
        w.kubikles.app.GetConfigMapYaml = () => new Promise(resolve => { w.finishRead = () => resolve('kind: ConfigMap'); });
    });
    await page.locator('.inspection-list thead input[type=checkbox]').check();
    await page.getByTitle('Delete selected resources').click();
    const dialog = page.getByRole('dialog', { name: 'Bulk action' });
    await expect(dialog.getByLabel('Include default/a-api')).not.toBeChecked();
    await dialog.getByLabel('Include default/a-api').check();
    await dialog.getByRole('button', { name: 'Backup YAML' }).click();
    await expect(dialog.getByRole('button', { name: 'Review 2' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancel backup' }).click();
    await page.evaluate(() => (window as any).finishRead());
    await expect(dialog).toContainText('Backup cancelled');
    await expect(dialog.getByRole('button', { name: 'Review 2' })).toBeEnabled();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    const calls = await page.evaluate(() => Object.keys((window as any).fixtureCalls));
    expect(calls).toEqual(['CheckBulkTarget']);
});

test('simulation separates draft counts, reset and apply, including controller and support objects', async ({ page }) => {
    const baseline = { namespaces: 1, nodes: 1, pods: 1, deployments: 1, services: 0, configMaps: 0, secrets: 0, statefulSets: 0,
        daemonSets: 0, jobs: 0, replicaSets: 0 };
    await launch(page, 'pods', 'desktop', { IsDebugClusterEnabled: true, GetCurrentContext: 'debug-cluster', ListContexts: ['debug-cluster'],
        GetDebugClusterConfig: { __responses: [baseline, baseline, { ...baseline, pods: 5 }] },
        SetDebugClusterConfig: { __responses: [null] }, ResetDebugCluster: { __responses: [null] },
    });
    await expect(page.locator('.context-tab[data-simulation=true]')).toContainText('Simulation');
    await page.getByText('Configure simulation').click();
    const modal = page.getByRole('dialog', { name: 'Simulation' });
    await expect(modal).toContainText('96 sample objects');
    await modal.getByLabel('Standalone pods').fill('2');
    await expect(modal).toContainText('97 sample objects');
    await modal.getByText('Review reset').click();
    await expect(modal).toContainText('Reset discards');
    await expect(modal).toContainText('96 sample objects');
    await modal.getByText('Reset simulation').click();
    await expect(modal.getByLabel('Standalone pods')).toHaveValue('1');
    await modal.getByLabel('Standalone pods').fill('5');
    await modal.getByText('Review changes').click();
    await modal.getByText('Apply counts').click();
    await expect(modal).toContainText('Applied · 100 objects');
    expect(await page.evaluate(() => (window as any).fixtureCalls.SetDebugClusterConfig)).toEqual([[{ ...baseline, pods: 5 }]]);
});

const yamlPod = `apiVersion: v1
kind: Pod
metadata:
  name: example-pod
  namespace: default
  uid: example-pod
  resourceVersion: "12"
  labels:
    color: blue
  ownerReferences:
  - kind: ReplicaSet
    name: cart-v1
    controller: true
spec:
  containers:
  - name: main
    image: app
`;
async function editPod(page: Page, responses: unknown[], updates: unknown[]) {
    await launch(page, 'pods', 'desktop', {
        GetPodYaml: {__responses: [yamlPod, ...responses]}, UpdatePodYaml: {__responses: updates},
        ResolveTopLevelOwner: {kind:'Deployment', name:'cart'},
    });
    await page.getByRole('button', {name:'Actions for example-pod'}).first().click();
    await page.getByRole('button',{name:'Edit',exact:true}).click();
    const edit = page.locator('.manifest-editor');
    await expect(edit.locator('.monaco-editor .view-lines').first()).toContainText('example-pod');
    return edit;
}
async function changeDraft(page: Page, value: string) {
    await page.evaluate(value => (window as any).monaco.editor.getModels().find((model: any) =>
        model.getValue().includes('example-pod')).setValue(value), value);
}

test('YAML draft survives a tab change, compares controllers and rebases before a checked save', async ({ page }) => {
    const live = yamlPod.replace('"12"','"13"').replace('blue','green').replace('image: app','image: app-v2');
    const saved = live.replace('"13"','"14"').replace('green','red');
    const edit = await editPod(page,[live,live,saved],[null]);
    await expect(edit).toContainText('ReplicaSet/cart-v1');
    await expect(edit.getByText('Edit Deployment')).toBeVisible();
    await changeDraft(page,yamlPod.replace('blue','red'));
    await expect(edit).toContainText('Unsaved');
    await clickRow(page, 'second-pod');
    await expect(edit).toBeHidden();
    await page.locator('[title="Unsaved draft"]').click();
    await expect(edit).toBeVisible();
    await edit.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+s');
    await expect(edit.getByText('Review merged draft')).toBeDisabled();
    await expect(edit.locator('.manifest-change').filter({hasText:'metadata.labels.color'})).toContainText('green');
    await edit.getByText('Use draft').click();
    await edit.getByText('Review merged draft').click();
    await expect(edit.getByText('Save changes')).toBeEnabled();
    await edit.getByText('Save changes').click();
    await expect(edit.locator('.manifest-identity')).toContainText('v14');
    const calls = await page.evaluate(() => (window as any).fixtureCalls.UpdatePodYaml);
    expect(calls).toHaveLength(1);
    expect(calls[0][2]).toContain('color: red');
    expect(calls[0][2]).toContain('image: app-v2');
    expect(calls[0][2]).toContain('resourceVersion: "13"');
});

test('YAML editor links server validation errors and guards discard and replacement', async ({ page }) => {
    const edit = await editPod(page,[yamlPod,yamlPod,yamlPod.replace('uid: example-pod','uid: replacement')],
        [{__fail: 'spec.containers[0].image: Required value'}]);
    await changeDraft(page,yamlPod.replace('image: app','image: ""'));
    await edit.getByText('Review changes').click();
    await edit.getByText('Save changes').click();
    await edit.getByRole('button', { name: /Line 17 .*Required value/ }).click();
    await edit.getByRole('button',{name:'Close'}).click();
    await page.getByRole('dialog',{ name: 'Discard unsaved draft?' }).getByText('Cancel').click();
    await edit.getByText('Review changes').click();
    await expect(edit).toContainText('Object identity changed');
    await expect(edit.getByText('Save changes')).toHaveCount(0);
    await edit.getByText('Back to editor').click();
    await edit.getByRole('button',{name:'Close'}).click();
    await page.getByText('Discard and close').click();
    await expect(edit).toHaveCount(0);
});

test('YAML review blocks a late conflict and distinguishes a successful write from a failed refresh', async ({page}) => {
    const changed = yamlPod.replace('"12"','"13"').replace('blue','green');
    const saved = changed.replace('"13"','"14"').replace('green','red');
    const edit = await editPod(page, [yamlPod,yamlPod,changed,changed,{__fail: 'timeout'},saved],
        [{__fail: '409 conflict'}, null]);
    await changeDraft(page,yamlPod.replace('blue','red'));
    await edit.getByText('Review changes').click();
    await edit.getByText('Save changes').click();
    await expect(edit.getByText('Review merged draft')).toBeDisabled();
    await edit.getByText('Use draft').click();
    await edit.getByText('Review merged draft').click();
    await edit.getByText('Save changes').click();
    await expect(edit.getByText(/Saved. Reload to check/)).toBeVisible();
    await expect(edit.getByText('Review changes')).toBeDisabled();
    await edit.getByText('Reload', { exact:true }).click();
    await expect(edit.locator('.manifest-identity')).toContainText('v14');
    expect(await page.evaluate(() => (window as any).fixtureCalls.UpdatePodYaml)).toHaveLength(2);
});

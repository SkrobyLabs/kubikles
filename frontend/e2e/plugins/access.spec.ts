import { expect, test, type Page } from '@playwright/test';
import { launch } from './bridge';

const meta = (name: string, namespace = 'default') => ({ name, namespace, uid: name + '-uid', resourceVersion: '12', creationTimestamp: '2026-05-01T00:00:00Z' });
const clickRow = async (page: Page, name: string) => {
    await page.locator('.inspection-list tbody tr').filter({ hasText: name }).first().click();
};

const role = { metadata: meta('limited'), rules: [
    { resources: ['pods'], apiGroups: [''], verbs: ['get'], resourceNames: ['orders'] },
    { resources: ['leases'], apiGroups: ['coordination.k8s.io'], verbs: ['*'] },
] };
const binding = { metadata: meta('limited-binding'), roleRef: { kind: 'Role', name: 'limited' }, subjects: [
    { kind: 'ServiceAccount', name: 'robot', namespace: 'other' }, { kind: 'ServiceAccount', name: 'reader', namespace: 'default' },
] };
const clusterRole = { ...role, metadata: meta('broad', ''), aggregationRule: { clusterRoleSelectors: [{ matchLabels: { share: 'yes' } }] } };
const globalBinding = { ...binding, metadata: meta('global-reader', ''), roleRef: { kind: 'ClusterRole', name: 'broad' } };
const fixtures = {
    ListRoles: [role], ListRoleBindings: [binding], GetRoleYaml: JSON.stringify(role),
    ListClusterRoles: [clusterRole, { metadata: { ...meta('contributor', ''), labels: { share: 'yes' } } }],
    ListClusterRoleBindings: [globalBinding],
};

test('account view connects mounting overrides to the visible binding scope and labels denied reads', async ({ page }) => {
    await launch(page, 'serviceaccounts', 'desktop', { ...fixtures, ListServiceAccounts: [{ metadata: meta('reader') }],
        ListPods: [{ metadata: meta('reader-pod'), spec: { serviceAccountName: 'reader', automountServiceAccountToken: false } }],
        ListClusterRoleBindings: { __fail: 'forbidden' } });
    await clickRow(page, 'reader');
    await expect(page.getByRole('table', { name: 'Account pods' })).toContainText('Disabled · Pod');
    await expect(page.getByRole('table', { name: 'Namespace bindings' })).toContainText('limited-binding');
    await expect(page.getByText('Access denied · cluster role bindings')).toBeVisible();
});

test('role rules reveal exact name restrictions and bound subjects', async ({ page }) => {
    await launch(page, 'roles', 'desktop', fixtures);
    await clickRow(page, 'limited');
    await expect(page.getByText('Wildcard rules · 1')).toBeVisible();
    await page.getByRole('button', { name: 'get pods · 1 rule' }).click();
    await expect(page.getByText('Resource names · orders')).toBeVisible();
    await expect(page.getByRole('table', { name: 'Namespace bindings' })).toContainText('other/robot');
});

test('aggregated cluster role resolves sources separately from its binding scope', async ({ page }) => {
    await launch(page, 'clusterroles', 'desktop', fixtures);
    await page.getByRole('button', { name: 'Rule coverage', exact: true }).click();
    const grid = page.getByRole('table', { name: 'Rule coverage' });
    await page.getByText('Wildcards only').click();
    await expect(grid).not.toContainText('contributor');
    await grid.getByText('broad').click();
    await page.getByText('share=yes · 1').click();
    await expect(page.locator('.inspection-card').getByText('contributor')).toBeVisible();
    await expect(page.getByRole('table', { name: 'Cluster bindings' })).toContainText('global-reader');
});

test('role binding preserves target namespace while stepping through identities and resolving rules', async ({ page }) => {
    await launch(page, 'rolebindings', 'desktop', fixtures);
    await clickRow(page, 'limited-binding');
    const card = page.locator('.inspection-card').filter({ hasText: 'Grant scope · default' });
    await expect(card).toContainText('other/robot');
    await expect(card.getByRole('table')).toContainText('pods');
    await card.getByText('Next').click();
    await expect(card).toContainText('default/reader');
    await expect(card).not.toContainText('other/robot');
});

test('cluster binding keeps account namespace distinct and the checker clears stale decisions', async ({ page }) => {
    await launch(page, 'clusterrolebindings', 'desktop', { ...fixtures, CheckRBACAccess: { __responses: [
        { allowed: false, reason: 'Review unavailable', indeterminate: true }, { allowed: true, reason: 'API response' },
    ] } });
    await page.getByRole('button', { name: 'Bound identities', exact: true }).click();
    await page.getByLabel('Account namespace').selectOption('other');
    const table = page.getByRole('table', { name: 'Bound identities' });
    await expect(table).not.toContainText('default/reader');
    await table.getByText('Check access').click();
    await expect(page.getByLabel('Subject name')).toHaveValue('robot');
    await expect(page.getByLabel('Target namespace')).toHaveValue('');
    await page.getByRole('button', { name: 'Check permission' }).click();
    await expect(page.getByText('Indeterminate')).toBeVisible();
    await page.getByLabel('Target namespace').fill('default');
    await expect(page.getByText('Indeterminate')).toHaveCount(0);
    await page.getByRole('button', { name: 'Check permission' }).click();
    await expect(page.getByText('Access Allowed', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as any).fixtureCalls.CheckRBACAccess[0])).toEqual(['ServiceAccount', 'robot', 'other', 'get', 'pods', '', '', '']);
});

const webhook = { metadata: meta('policy', ''), webhooks: [{ name: 'policy.example', reinvocationPolicy: 'IfNeeded',
    rules: [{ operations: ['CREATE'], apiGroups: ['apps'], apiVersions: ['v1'], resources: ['deployments'] }],
    timeoutSeconds: 3, namespaceSelector: { matchLabels: { team: 'orders' } },
    clientConfig: { service: { namespace: 'default', name: 'policy-api' } },
}] };

for (const kind of ['Validating', 'Mutating']) {
    test(kind + ' webhook shows selectors, service port evidence and configured rules', async ({ page }) => {
        await launch(page, kind.toLowerCase() + 'webhooks', 'desktop', {
            ['List' + kind + 'WebhookConfigurations']: [webhook],
            GetServiceYaml: JSON.stringify({ metadata: meta('policy-api'), spec: { ports: [{ name: 'https', port: 443 }] } }),
            ListEndpointSlices: [{ metadata: { ...meta('policy-1'), labels: { 'kubernetes.io/service-name': 'policy-api' } },
                ports: [{ name: 'https', port: 8443 }], endpoints: [{ conditions: { ready: true } }, { conditions: {} }] }],
        });
        await page.getByRole('button', { name: 'Rules', exact: true }).click();
        const rules = page.getByRole('table', { name: 'Admission rules' });
        await expect(rules).toContainText('deployments');
        await expect(rules).toContainText('Fail · 3s');
        if (kind === 'Mutating') await expect(rules).toContainText('IfNeeded');
        await rules.getByText('policy.example').click();
        await page.getByText(/Selectors and target/).click();
        await expect(page.getByText('Namespaces · team=orders')).toBeVisible();
        await expect(page.getByText('1 / 2 ready · 1 unknown')).toBeVisible();
    });
}

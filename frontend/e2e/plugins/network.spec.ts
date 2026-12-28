import { expect, test, type Page } from '@playwright/test';
import { launch } from './bridge';

const meta = (name: string, namespace = 'default') => ({ name, namespace, uid: name + '-uid', resourceVersion: '12', creationTimestamp: '2026-05-01T00:00:00Z' });
const clickRow = async (page: Page, name: string) => {
    await page.locator('.inspection-list tbody tr').filter({ hasText: name }).first().click();
};

const service = { metadata: meta('api-service'), spec: {
    selector: { app: 'web' }, ports: [{ name: 'http', port: 80, targetPort: 8080 }], clusterIP: '10.0.0.8', type: 'ClusterIP',
} };
const backend = { metadata: { ...meta('api-pod'), labels: { app: 'web' } }, spec: { nodeName: 'worker-a', containers: [] },
    status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'False', reason: 'ContainersNotReady' }] } };
const ingress = { metadata: meta('public-api'), spec: { ingressClassName: 'front', tls: [{ hosts: ['api.example.org'], secretName: 'api-tls' }],
    rules: [{ host: 'api.example.org', http: { paths: [
        { path: '/v2', pathType: 'Prefix', backend: { service: { name: 'api-service', port: { name: 'http' } } } },
        { path: '/old', pathType: 'Exact', backend: { service: { name: 'removed', port: { number: 90 } } } },
    ] } }] },
};
const endpoint = { addresses: ['10.20.30.40'], zone: 'east', conditions: { ready: false, serving: true, terminating: true },
    targetRef: { kind: 'Pod', name: 'api-pod', uid: 'api-pod-uid' } };
const slice = { metadata: { ...meta('slice-a'), labels: { 'kubernetes.io/service-name': 'api-service' } }, addressType: 'IPv4',
    ports: [{ name: 'http', port: 8080 }], endpoints: [endpoint, { ...endpoint, conditions: {}, targetRef: { ...endpoint.targetRef, uid: 'former' } }] };
const fixtures = { ListServices: [service], ListEndpointSlices: [slice], ListIngresses: [ingress], ListPods: [backend],
    ListNodes: [{ metadata: { name: 'worker-a', uid: 'worker-a-uid' } }] };

test('Service follows a zero endpoint count through selectors and traces target UID changes', async ({ page }) => {
    await launch(page, 'services', 'desktop', fixtures);
    await clickRow(page, 'api-service');
    const readiness = page.getByRole('table', { name: 'Service port readiness' });
    await expect(readiness).toContainText('0 / 2');
    await expect(page.getByRole('table', { name: 'Related pods' })).toContainText('ContainersNotReady');
    await page.locator('.object-heading').getByTitle('Dependencies', { exact: true }).click();
    const routes = page.getByRole('table', { name: 'Route dependencies' });
    await expect(routes).toContainText('spec.rules[0].http.paths[0].backend');
    await expect(routes).toContainText('worker-a');
    await page.getByRole('button', { name: /Expand siblings/ }).click();
    await expect(routes).toContainText('UID changed');
    await page.getByRole('button', { name: 'Graph', exact: true }).click();
    await expect(page.getByText('No dependencies found for this resource')).toBeVisible();
    await page.getByRole('button', { name: 'Route table', exact: true }).click();
    await expect(routes).toBeVisible();
});

test('denied endpoint slices do not appear to be an empty service', async ({ page }) => {
    await launch(page, 'services', 'desktop', { ...fixtures, ListEndpointSlices: { __fail: 'Forbidden' } });
    await clickRow(page, 'api-service');
    await expect(page.locator('.object-details')).toContainText('Access denied · EndpointSlices');
    await expect(page.getByRole('table', { name: 'Service port readiness' })).toContainText('Unavailable');
});

test('truncated Endpoints lead to a slice preserving repeated addresses and independent flags', async ({ page }) => {
    await launch(page, 'endpoints', 'desktop', { ...fixtures, ListEndpoints: [{
        metadata: { ...meta('api-service'), annotations: { 'endpoints.kubernetes.io/over-capacity': 'truncated' } },
        subsets: [{ addresses: [{ ip: '10.20.30.40' }], notReadyAddresses: [{ ip: '10.20.30.41', targetRef: endpoint.targetRef }] }],
    }] });
    await clickRow(page, 'api-service');
    await expect(page.locator('.object-details')).toContainText('Truncated by Kubernetes');
    await page.getByRole('button', { name: 'Follow EndpointSlices' }).click();
    const rows = page.getByRole('table', { name: /IPv4 · east/ }).locator('tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(rows.first().locator('td').nth(1)).toHaveText('No');
    await expect(rows.first().locator('td').nth(2)).toHaveText('Yes');
    await expect(rows.first().locator('td').nth(3)).toHaveText('Yes');
    await expect(rows.last().locator('td').nth(1)).toHaveText('Unknown');
});

test('grouped slices preserve source identity and expand to show ports', async ({ page }) => {
    await launch(page, 'endpointslices', 'desktop', fixtures);
    await page.getByRole('button', { name: 'By service', exact: true }).click();
    const rows = page.getByRole('table', { name: /IPv4 · east/ }).locator('tbody tr');
    await rows.first().locator('summary').click();
    await expect(rows.first()).toContainText('8080/TCP');
    await rows.first().getByRole('button', { name: 'slice-a' }).click();
    await expect(page.locator('.object-details:visible')).toContainText('Address Type');
});

test('Ingress routes separate absent Services from valid ports and inspect expiry on demand', async ({ page }) => {
    await launch(page, 'ingresses', 'desktop', { ...fixtures, GetIngressCertificateInfo: { __responses: [
        [{ notAfter: '2027-01-10', isExpired: false, daysUntilExpiry: 15, dnsNames: ['*.example.org'] }],
    ] } });
    await clickRow(page, 'public-api');
    const table = page.getByRole('table', { name: 'api.example.org routes' });
    await expect(table).toContainText('Found · show in list');
    await expect(table).toContainText('Missing Service');
    expect(await page.evaluate(() => (window as any).fixtureCalls?.GetIngressCertificateInfo)).toBeUndefined();
    await page.getByRole('button', { name: 'Check expiry', exact: true }).click();
    await expect(page.locator('.object-details')).toContainText('15d left');
    await expect(page.locator('.object-details')).toContainText('DNS SAN match');
    expect(await page.evaluate(() => (window as any).fixtureCalls.GetIngressCertificateInfo)).toEqual([['default', 'public-api', 'public-api-uid', 'api-tls']]);
});

test('Ingress route lookup identifies denied service access', async ({ page }) => {
    await launch(page, 'ingresses', 'desktop', { ...fixtures, ListServices: { __fail: 'forbidden' } });
    await clickRow(page, 'public-api');
    const table = page.getByRole('table', { name: 'api.example.org routes' });
    await expect(table).toContainText('Access denied');
    await expect(table).not.toContainText('Missing Service');
});

test('Ingress class reveals competing defaults and explicit assignments', async ({ page }) => {
    const cls = (name: string) => ({ metadata: { ...meta(name), annotations: { 'ingressclass.kubernetes.io/is-default-class': 'true' } },
        spec: { controller: 'example/controller', parameters: { kind: 'ConfigMap', name: 'controller-config' } } });
    await launch(page, 'ingressclasses', 'desktop', { ...fixtures, ListIngressClasses: [cls('front'), cls('other')] });
    await clickRow(page, 'front');
    await expect(page.locator('.object-details')).toContainText('Competing defaults · front, other');
    await page.getByRole('button', { name: /Inspect explicit assignments/ }).click();
    await expect(page.getByRole('table', { name: 'Assigned ingresses' })).toContainText('api.example.org/v2');
});

test('policy intent retains CIDR exceptions and separates denied namespace reads from no matches', async ({ page }) => {
    await launch(page, 'networkpolicies', 'desktop', { ...fixtures, ListNamespaces: { __fail: 'forbidden' }, ListNetworkPolicies: [{
        metadata: meta('only-api'), spec: { podSelector: { matchLabels: { app: 'web' } }, policyTypes: ['Ingress', 'Egress'],
            ingress: [{ from: [{ namespaceSelector: { matchExpressions: [{ key: 'tier', operator: 'In', values: ['edge'] }] } }],
                ports: [{ port: 8080, endPort: 8090 }] }], egress: [{ to: [{ ipBlock: { cidr: '10.0.0.0/8', except: ['10.1.0.0/16'] } }] }] },
    }] });
    await clickRow(page, 'only-api');
    await expect(page.getByRole('table', { name: 'Related pods' })).toContainText('api-pod');
    await page.getByRole('button', { name: /tier In/ }).click();
    await expect(page.locator('.policy-lanes')).toContainText('Access denied · namespaces');
    await expect(page.locator('.policy-lanes')).toContainText('Except 10.1.0.0/16');
    await expect(page.locator('.policy-lanes')).toContainText('8080–8090/TCP');
});

test('backend inventory groups selected services without treating unreadable pools as zero', async ({ page }) => {
    await launch(page, 'services', 'desktop', { ...fixtures, ListEndpointSlices: { __fail: 'Forbidden' } });
    await page.getByRole('button', { name: 'Backends', exact: true }).click();
    const table = page.getByRole('table', { name: 'Service backends' });
    await expect(table).toContainText('Access denied');
    await page.getByRole('button', { name: 'Zero ready', exact: true }).click();
    await expect(table.locator('tbody tr')).toHaveCount(0);
});

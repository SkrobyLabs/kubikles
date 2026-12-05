import { describe, expect, it } from 'vitest';
import { actionFromTabId, deriveTabLink } from './tabLink';
import { ALL_PODS } from '~/constants/logs';

describe('actionFromTabId', () => {
    it.each([
        ['deps-ctx-pod-ns-name', 'deps'],
        ['yaml-ctx-deployment-ns-name', 'edit'],
        ['ctx-cr-yaml-g-r-ns-name', 'edit'],
        ['crd-ctx-name', 'edit'],
        ['details-ctx-pod-ns-name', 'details'],
        ['logs-ctx-ns-pod', 'logs'],
        ['debug-logs', undefined],
    ])('%s gives %s', (id, action) => {
        expect(actionFromTabId(id)).toBe(action);
    });
});

describe('deriveTabLink', () => {
    it('takes the action from the label and the view from the kind', () => {
        expect(deriveTabLink({ id: 'x', actionLabel: 'Edit', resourceMeta: { kind: 'Network Policy', name: 'deny', namespace: 'web' } }))
            .toEqual({ kind: 'NetworkPolicy', view: 'networkpolicies', action: 'edit', namespace: 'web', name: 'deny' });
    });

    it('falls back to the tab id when there is no label', () => {
        expect(deriveTabLink({ id: 'logs-ctx-web-api-0', resourceMeta: { kind: 'Pod', name: 'api-0', namespace: 'web' } }))
            .toMatchObject({ action: 'logs', view: 'pods' });
    });

    it('gives no link for a tab whose kind has no list view', () => {
        // A lowercase kind (AI chat navigation) or an unknown kind has no view: copying it would give a dead link.
        expect(deriveTabLink({ id: 'yaml-x', resourceMeta: { kind: 'deployment', name: 'app' } })).toBeUndefined();
        expect(deriveTabLink({ id: 'yaml-x', resourceMeta: { kind: 'Widget', name: 'w' } })).toBeUndefined();
    });

    it('gives no link for the all-pods logs tab or a tab without an object', () => {
        expect(deriveTabLink({ id: 'logs-x', resourceMeta: { kind: 'Deployment', name: ALL_PODS } })).toBeUndefined();
        expect(deriveTabLink({ id: 'perf', actionLabel: 'Edit' })).toBeUndefined();
        expect(deriveTabLink({ id: 'x', actionLabel: 'Unknown', resourceMeta: { kind: 'Pod', name: 'p' } })).toBeUndefined();
    });

    it('derives nothing for custom resource tabs, whose Kind can collide with a built-in kind', () => {
        expect(deriveTabLink({ id: 'details-cr-ctx-serving.knative.dev-services-web/api', resourceMeta: { kind: 'Service', name: 'api', namespace: 'web' } })).toBeUndefined();
        expect(deriveTabLink({ id: 'ctx-cr-yaml-serving.knative.dev-services-web-api', resourceMeta: { kind: 'Service', name: 'api', namespace: 'web' } })).toBeUndefined();
    });
});

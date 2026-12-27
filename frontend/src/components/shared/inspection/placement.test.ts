import { describe, it, expect } from 'vitest';
import { labelsMatch, nodeMatches, pinnedNode, daemonPlacement, ordinalSlots } from './placement';

describe('placement evidence', () => {
    const node = { metadata: { name: 'n1', labels: { pool: 'general', generation: '4' } } };
    const target = { affinity: { nodeAffinity: { requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms: [
        { matchFields: [{ key: 'metadata.name', operator: 'In', values: ['n1'] }] },
    ] } } } };
    it('evaluates OR between terms, AND within terms and does not claim unknown rules match', () => {
        expect(nodeMatches(node, target)).toBe(true);
        expect(nodeMatches(node, { ...target, nodeSelector: { pool: 'other' } })).toBe(false);
        expect(labelsMatch({}, { matchExpressions: [{ key: 'role', operator: 'NotIn', values: ['api'] }] })).toBe(true);
        expect(labelsMatch(undefined, {})).toBe(true);
        expect(labelsMatch({}, { matchExpressions: [{ operator: 'FutureRule' }] })).toBeUndefined();
        expect(labelsMatch(node.metadata.labels, { matchExpressions: [{ key: 'generation', operator: 'Gt', values: ['3'] }] })).toBe(true);
    });
    it('requires a specific target to distinguish unscheduled from an unknown placement', () => {
        expect(pinnedNode({ spec: target })).toBe('n1');
        expect(daemonPlacement(node, [{ spec: target }], {}).state).toBe('Unscheduled');
        expect(daemonPlacement(node, [], {}).state).toBe('Unknown');
        expect(daemonPlacement(node, [], { nodeSelector: { pool: 'other' } }).state).toBe('Ineligible');
        expect(daemonPlacement(node, undefined, { nodeSelector: { pool: 'other' } }).state).toBe('Unknown');
        expect(daemonPlacement(node, [{ spec: { nodeName: 'n1' }, status: { conditions: [{ type: 'Ready', status: 'False' }] } }], {}).state).toBe('Unavailable');
    });
    it('bounds large ordinal sets and keeps expected claims separate from actual references', () => {
        const set = { metadata: { name: 'db' }, spec: { replicas: 10000000, ordinals: { start: 5 }, volumeClaimTemplates: [{ metadata: { name: 'data' } }] } };
        const { slots } = ordinalSlots(set, [{ metadata: { name: 'db-5' }, spec: { volumes: [{ name: 'data', persistentVolumeClaim: { claimName: 'real' } }] } }], [], 0, 10);
        expect(slots).toHaveLength(10);
        expect(slots[0].volumes[0]).toMatchObject({ name: 'real', reported: true });
        expect(slots[1].volumes[0]).toMatchObject({ name: 'data-db-6', reported: false });
    });
});

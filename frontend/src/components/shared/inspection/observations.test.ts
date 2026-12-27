import { describe, expect, it } from 'vitest';
import { belongsTo, quantity, quotaRows, workloadConcern } from './observations';

describe('relationship evidence', () => {
    it('compares compatible quantities without fabricating missing observations', () => {
        expect(quantity('1.5Gi')).toBe(quantity('1536Mi'));
        expect(quantity('3e3')).toBe(quantity('3k'));
        expect(quantity('750m')).toBe(0.75);
        expect(quantity('n/a')).toBeNull();
        const rows = quotaRows({ spec: { hard: { pods: '0', cpu: '1', memory: '512Mi' } },
            status: { used: { pods: '0', cpu: '1250m' } } });
        expect(rows.map(r => r.fraction)).toEqual([0, -0.25, null]);
    });
    it('checks namespace and owner incarnation', () => {
        const ref = { kind: 'Job', name: 'worker', uid: 'v1' };
        const pod = { metadata: { namespace: 'a', ownerReferences: [ref] } };
        const owner = { metadata: { namespace: 'a', name: 'worker', uid: 'v1' } };
        expect(belongsTo(pod, owner, 'Job')).toBe(true);
        expect(belongsTo(pod, { metadata: { ...owner.metadata, uid: 'v2' } }, 'Job')).toBe(false);
        expect(belongsTo(pod, { metadata: { ...owner.metadata, namespace: 'b' } }, 'Job')).toBe(false);
    });
    it('distinguishes terminal failure from a retried job and intentional scale to zero', () => {
        expect(workloadConcern('Job', { status: { failed: 1, succeeded: 1 } })).toBeNull();
        expect(workloadConcern('Deployment', { spec: { replicas: 0 }, status: {} })).toBeNull();
        expect(workloadConcern('Deployment', { spec: { replicas: 4 }, status: { availableReplicas: 2 } })).toBe('2 / 4 available');
        expect(workloadConcern('Pod', { status: { initContainerStatuses: [{ state: { waiting: { reason: 'ImagePullBackOff' } } }] } })).toBe('ImagePullBackOff');
    });
});

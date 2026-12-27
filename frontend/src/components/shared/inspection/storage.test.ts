import { describe, expect, it } from 'vitest';
import { claimIdentity, consumersByClaim, lifecycleMode, registrationGrid } from './storage';

describe('storage associations', () => {
    it('does not infer binding from a name without UID', () => {
        const claim = { metadata: { name: 'logs', namespace: 'a', uid: 'current' } };
        const volume = (uid?: string) => ({ spec: { claimRef: { ...claim.metadata, uid } } });
        expect(claimIdentity(volume(), claim)).toBe('unknown');
        expect(claimIdentity(volume('old'), claim)).toBe('replaced');
        expect(claimIdentity(volume('current'), claim)).toBe('match');
    });

    it('groups block devices and init mounts by namespace and claim', () => {
        const pod = (namespace: string) => ({ metadata: { namespace }, spec: {
            volumes: [{ name: 'data', persistentVolumeClaim: { claimName: 'orders' } }],
            initContainers: [{ name: 'prepare', volumeMounts: [{ name: 'data', mountPath: '/data' }] }],
            containers: [{ name: 'app', volumeDevices: [{ name: 'data', devicePath: '/dev/volume' }] }],
        } });
        const values = consumersByClaim([pod('one'), pod('two')]);
        expect(values.size).toBe(2);
        expect(values.get('two/orders')?.[0].mounts).toEqual(['prepare · /data', 'app · /dev/volume']);
    });

    it('retains registrations without a readable Node and keeps missing declarations distinct', () => {
        const record = { metadata: { name: 'worker' }, spec: { drivers: [{ name: 'local' }] } };
        const grid = registrationGrid(undefined, [record], ['cloud']);
        expect(grid.drivers).toEqual(['cloud', 'local']);
        expect(grid.rows[0].registration).toBe(record);
        expect(lifecycleMode({}, 'Persistent')).toBe('Undeclared');
    });
});

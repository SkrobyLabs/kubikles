import { describe, expect, it } from 'vitest';
import { defaultListOrder, listShortcut } from './resourceAttention';
import { compileColumnFilters } from './resourceListPipeline';

describe('resource attention shortcuts', () => {
    it.each([
        ['nodes', 'conditions', 'Ready', ['NotReady', 'MemoryPressure', 'NotReady,DiskPressure,NetworkUnavailable']],
        ['pods', 'status', 'Running', ['Init:CrashLoopBackOff', 'Pending', 'ErrImagePull', 'CreateContainerConfigError']],
        ['events', 'type', 'Normal', ['Warning']],
        ['pvcs', 'status', 'Bound', ['Lost', 'Pending']],
    ] as const)('uses the existing filter pipeline for %s', (resource, key, good, unhealthy) => {
        const columns = [{ key }];
        const quick = listShortcut(resource, columns)!;
        const filter = compileColumnFilters(columns, { [quick.key]: { type: 'regex', pattern: quick.pattern } })!;
        expect(filter({ [key]: good })).toBe(false);
        for (const value of unhealthy) expect(filter({ [key]: value })).toBe(true);
    });

    it('does not invent filters for missing fields or reorder unrelated data', () => {
        const fields = ['name', 'cpu', 'memory', 'status', 'namespace', 'actions'].map(key => ({ key }));
        expect(listShortcut('nodes', fields)).toBeUndefined();
        expect(defaultListOrder(fields).map(f => f.key)).toEqual(['name', 'namespace', 'status', 'cpu', 'memory', 'actions']);
        expect(fields[1].key).toBe('cpu');
    });
});

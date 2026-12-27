import { it, expect } from 'vitest';
import { fieldChanges } from './changes';

it('compares retained template containers by name and records order separately', () => {
    const a = { name: 'web', image: 'v1' }, b = { name: 'worker', image: 'x' };
    expect(fieldChanges({ containers: [a, b] }, { containers: [b, { ...a, image: 'v2' }] })).toEqual([
        { path: 'containers (order)', before: ['web','worker'], after: ['worker','web'] },
        { path: 'containers.web.image', before: 'v1', after: 'v2' },
    ]);
    expect(fieldChanges({ requests: { 'requests.cpu': '0' } }, { requests: {} })[0].path).toBe('requests["requests.cpu"]');
    expect(fieldChanges({ a: null }, {})).toHaveLength(1);
});

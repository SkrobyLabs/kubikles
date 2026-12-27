import { expect, it } from 'vitest';
import { preferredServedVersion } from './servedVersion';

it('only offers readable versions in the sidebar and command palette', () => {
    const retired = { name: 'old', storage: true, served: false };
    const deprecated = { name: 'beta', served: true, deprecated: true };
    const current = { name: 'v1', served: true };
    expect(preferredServedVersion([retired])).toBeUndefined();
    expect(preferredServedVersion([retired, deprecated, current])).toBe('v1');
    expect(preferredServedVersion([deprecated])).toBe('beta');
    expect(preferredServedVersion([current, { ...current, storage: true, name: 'v2' }])).toBe('v2');
});

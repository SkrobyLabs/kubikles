import { expect, it } from 'vitest';
import { accountBinding, bindingSubjects, referencesRole, ruleMatrix, tokenSetting } from './access';

it('uses the binding namespace only for implicit account namespaces', () => {
    const item = { metadata: { namespace: 'one' }, subjects: [
        { kind: 'ServiceAccount', name: 'a' }, { kind: 'ServiceAccount', name: 'b', namespace: 'two' },
    ] };
    expect(bindingSubjects(item).map(s => s.namespace)).toEqual(['one', 'two']);
    expect(accountBinding(item, { kind: 'ServiceAccount', name: 'a', namespace: 'two' })).toBeUndefined();
    expect(tokenSetting({ spec: { automountServiceAccountToken: false } }, { automountServiceAccountToken: true })).toBe('Disabled · Pod');
});

it('does not transfer a namespaced role to a same-named cluster role', () => {
    const binding = { metadata: { namespace: 'one' }, roleRef: { kind: 'Role', name: 'view' } };
    const role = { metadata: { name: 'view', namespace: 'two' } };
    expect(referencesRole(binding, 'Role', role)).toBe(false);
    expect(referencesRole(binding, 'ClusterRole', role)).toBe(false);
});

it('groups repeated resources without losing the source rule indexes', () => {
    const matrix = ruleMatrix([{ resources: ['pods'], verbs: ['get'] }, { resources: ['pods'], verbs: ['get', 'list'] }]);
    expect(matrix.rows[0].columns.get('get')).toEqual([0, 1]);
    expect(matrix.rows[0].columns.get('list')).toEqual([1]);
});

import { expect, it } from 'vitest';
import { inspectManifest } from './manifest';
import { resourceTemplates } from './resourceTemplates';

it('starts from every original template and preserves cluster-scoped kinds', () => {
    for (const create of Object.values(resourceTemplates)) {
        const draft = inspectManifest(create('billing'));
        expect(draft.issues, draft.kind).toEqual([]);
        expect(draft.namespace).toBe(draft.scope ? 'billing' : '');
    }
});

it('retains custom keys, inline comments, quoted values and block scalars', () => {
    const draft = inspectManifest(`kind: Custom
apiVersion: tools.example.com/v1
metadata:
  name: old # identity
spec:
  age: '01'
  shell: |
    echo word
    exit
`);
    const next = draft.setIdentity('name', 'c.d');
    expect(next).toContain('name: c.d # identity');
    expect(next).toContain("age: '01'");
    expect(next).toContain('echo word\n    exit');
    expect(inspectManifest(next).name).toBe('c.d');
});

it('maps an indexed error and missing child to their closest visible YAML lines', () => {
    const draft = inspectManifest(resourceTemplates.deployments('orders'));
    expect(draft.lineFor('spec.template.spec.containers[0].image')).toBe(18);
    expect(draft.lineFor('spec.template.spec.containers[0].missing')).toBe(17);
    expect(draft.lineFor('metadata.name')).toBe(4);
});

it('keeps malformed, duplicate and multi-document input out of review', () => {
    for (const text of ['{', 'kind: Pod\nkind: Pod', resourceTemplates.pods() + '---\n' + resourceTemplates.secrets()]) {
        expect(inspectManifest(text).issues.length).toBeGreaterThan(0);
        expect(inspectManifest(text).editable).toBe(false);
    }
});

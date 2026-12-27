import { expect, it } from 'vitest';
import { reviewRevisions, revision, serverIssue } from './manifestMerge';

const start = `metadata:
  name: cart
  namespace: shop
  resourceVersion: "208"
  uid: 845a
  labels:
    example.io/foo: a
spec:
  replicas: 1
  args: [one]
`;
const after = start.replace('208','209');
const base = revision(start);

it('rebases only the edited fields and leaves comments, dotted keys and server additions intact', () => {
    const edit = revision(start.replace('foo: a', 'foo: b # canary'));
    const live = revision(after.replace('replicas: 1','replicas: 3') + 'status: {ready: 1}\n');
    const plan = reviewRevisions(base, edit, live);
    expect(plan.conflicts).toEqual([]);
    expect(plan.newer).toBe(true);
    expect(edit.lineFor(plan.changes[0].path)).toBe(7);
    const result = plan.merge({});
    expect(result).toContain('# canary');
    expect(revision(result).value).toMatchObject({ metadata: { resourceVersion: '209', labels: { 'example.io/foo': 'b' } },
        spec: { replicas: 3 }, status: { ready: 1 } });
});

it('requires explicit resolution for modified vs deleted fields and concurrent list updates', () => {
    const edit = revision(start.replace('1','2').replace('[one]', '[new, one]'));
    const live = revision(after.replace('  replicas: 1\n', '').replace('[one]', '[one, two]'));
    const plan = reviewRevisions(base, edit, live);
    expect(plan.conflicts.map(c => c.field)).toEqual(['spec.replicas', 'spec.args']);
    expect(() => plan.merge({'spec.replicas':'live'})).toThrow();
    expect(revision(plan.merge({'spec.replicas':'live','spec.args':'draft'})).value.spec).toEqual({args:['new','one']});
    expect(revision(plan.merge({'spec.replicas':'draft','spec.args':'live'})).value.spec).toEqual({replicas:2,args:['one','two']});
});

it('blocks edits to identity and never merges across object replacements or a malformed draft', () => {
    for (const s of ['shop','cart','845a','208']) {
        const changed = revision(start.replace(s, 'other'));
        expect(reviewRevisions(base,changed,base).issues.length).toBeGreaterThan(0);
        if (s !== '208') expect(() => reviewRevisions(base,base,changed).merge({})).toThrow();
    }
    expect(reviewRevisions(base,revision('metadata: [\n'),base).issues.length).toBeGreaterThan(0);
    expect(revision('name: *missing').issues.length).toBeGreaterThan(0);
});

it('maps API errors to a field or line', () => {
    expect(serverIssue('The Pod "foo" is invalid: spec.containers[1].image: Required value').field).toBe('spec.containers[1].image');
    expect(serverIssue('yaml: line 12: expected a number').line).toBe(12);
});

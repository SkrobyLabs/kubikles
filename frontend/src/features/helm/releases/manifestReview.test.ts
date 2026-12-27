import { describe, expect, it } from 'vitest';
import { rendering, reviewChanges, maskedValues } from './manifestReview';

const doc = (kind: string, name: string, spec: object = {}) => JSON.stringify({ kind, apiVersion: 'v1', metadata: { name }, ...spec });
const secret = doc('Secret', 'db', { data: { token: 'encoded-value' }, stringData: { key: 'sensitive-material' },
    metadata: { name: 'db', annotations: { copied: 'sensitive-material' } } });

describe('Helm artifact review', () => {
    it('omits Secret bodies from comparisons, annotations, nested lists and YAML copies', () => {
        const item = rendering(doc('List', 'all', { items: [JSON.parse(secret)] }), 'prod');
        expect(item.text).toContain('masked');
        expect(JSON.stringify([...item.items.values()]) + item.text).not.toMatch(/sensitive-material|encoded-value/);
        expect(JSON.stringify(maskedValues({ nested: { adminPassword: 'sensitive-material' } }))).not.toContain('sensitive-material');
    });
    it('distinguishes updates, removals, creates and hooks', () => {
        const hook = doc('Job', 'migration', { metadata: { name: 'migration', annotations: { 'helm.sh/hook': 'pre-upgrade' } } });
        const left = rendering([doc('Service', 'api'), doc('Pod', 'db')].join('\n---\n'), 'prod');
        const right = rendering([doc('Service', 'api', { spec: { type: 'NodePort' } }), doc('Service', 'ui'), hook].join('\n---\n'), 'prod');
        expect(Object.keys(reviewChanges(left, right)).sort()).toEqual(['Creates', 'Hooks', 'Removals', 'Updates']);
    });
    it('never reports all resources removed on invalid or cyclic input', () => {
        for (const raw of ['kind: [secret', 'kind: Pod\nmetadata: {name: x}\nspec: &cycle [*cycle]']) {
            const proposed = rendering(raw, 'prod');
            expect(proposed.issues.length).toBeGreaterThan(0);
            expect(reviewChanges(rendering(secret, 'prod'), proposed)).not.toHaveProperty('Removals');
        }
    });
});

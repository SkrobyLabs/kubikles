import { describe, expect, it } from 'vitest';
import { CONTEXT_COLORS, contextColor, neighbourAfterClose } from './contextTabs';

describe('contextColor', () => {
    it('gives the same context the same colour', () => {
        expect(contextColor('prod-eu')).toBe(contextColor('prod-eu'));
    });

    it('picks from a palette of at least 6 distinct colours', () => {
        expect(new Set(CONTEXT_COLORS).size).toBeGreaterThanOrEqual(6);
        const names = ['prod-eu', 'staging-us', 'dev-local', 'kind-kind', 'minikube', 'docker-desktop', 'gke_a', 'eks-b'];
        for (const name of names) expect(CONTEXT_COLORS).toContain(contextColor(name));
        expect(new Set(names.map(contextColor)).size).toBeGreaterThan(1);
    });
});

describe('neighbourAfterClose', () => {
    const tabs = [
        { id: 'a', context: 'a', view: 'pods' },
        { id: 'b', context: 'b', view: 'pods' },
        { id: 'c', context: 'c', view: 'pods' },
    ];

    it('picks the left neighbour', () => {
        expect(neighbourAfterClose(tabs, 'b')?.id).toBe('a');
        expect(neighbourAfterClose(tabs, 'c')?.id).toBe('b');
    });

    it('picks the right neighbour for the first tab', () => {
        expect(neighbourAfterClose(tabs, 'a')?.id).toBe('b');
    });

    it('returns null for the only tab or an unknown tab', () => {
        expect(neighbourAfterClose([tabs[0]], 'a')).toBeNull();
        expect(neighbourAfterClose(tabs, 'x')).toBeNull();
    });
});

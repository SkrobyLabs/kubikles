import { describe, expect, it, vi } from 'vitest';

// The windowed CustomResourceDefinition list: column builders cover the generated schema, render from
// cells only, and draw the version badges in the legacy order.
vi.mock('~/components/shared/MenuBound', () => ({ default: () => null }));

import { schemaColumnKeys } from '~/lib/views/schema';
import { text, recordingItem } from '../../viewColumnTestSupport';
import { buildCRDViewColumns, parseVersionBadges, renderVersionBadges, CRD_PINNED_COLUMNS } from './viewColumns';
import { crdSemantics, crdVersionBadges, crdVersionBadgesText } from './semantics';

const noop = vi.fn();
const cols = buildCRDViewColumns({ onEditYaml: noop, onDelete: noop });
const col = (k: string) => cols.find(c => c.key === k)!;
const cells = { resource: 'Widget', group: 'example.io', version: 'v1', scope: 'Namespaced', age: null, versionBadges: '[["v1","storage"],["v1beta1","served"]]' };

describe('crds view columns', () => {
    it('presents every schema column exactly once plus the actions column', () => {
        const keys = cols.map(c => c.key);
        for (const k of schemaColumnKeys('crds')) expect(keys.filter(x => x === k)).toHaveLength(1);
        expect(keys.filter(k => !schemaColumnKeys('crds').includes(k))).toEqual(['actions']);
        for (const k of CRD_PINNED_COLUMNS) expect(schemaColumnKeys('crds')).toContain(k);
    });

    it('renders only from cells that the schema provides, and shows dashes for empty text', () => {
        const allowed = new Set(schemaColumnKeys('crds').map(k => `cells.${k}`));
        for (const c of cols.filter(c => c.key !== 'actions')) {
            const { item, reads } = recordingItem(cells);
            c.render(item);
            for (const r of reads) {
                if (r.startsWith('cells.')) expect(allowed.has(r), `${c.key} read ${r}`).toBe(true);
                else expect(['metadata.name', 'metadata.namespace', 'metadata.uid']).toContain(r);
            }
        }
        expect(text(col('resource').render(recordingItem({ ...cells, resource: '' }).item))).toBe('-');
        expect(text(col('group').render(recordingItem({ ...cells, group: '' }).item))).toBe('-');
        expect(text(col('scope').render(recordingItem({ ...cells, scope: '' }).item))).toBe('-');
    });

    it('draws at most three badges and the rest as a count', () => {
        const many = [['v1', 'storage'], ['v2', 'served'], ['v3', 'served'], ['v4', 'deprecated'], ['v5', 'deprecated']];
        expect(text(col('version').render(recordingItem({ ...cells, versionBadges: JSON.stringify(many) }).item))).toBe('v1v2v3+2');
        expect(text(col('version').render(recordingItem({ ...cells, versionBadges: '' }).item))).toBe('');
    });

    it('colours and titles a badge by its kind', () => {
        const el: any = renderVersionBadges([{ name: 'v1', kind: 'storage' }, { name: 'v0', kind: 'deprecated' }]);
        const [a, b] = el.props.children[0];
        expect(a.props.title).toBe('Storage version');
        expect(a.props.className).toContain('text-blue-400');
        expect(b.props.title).toBe('Deprecated');
        expect(b.props.className).toContain('text-yellow-400');
    });
});

describe('the shared version semantics', () => {
    const crd = { spec: { versions: [
        { name: 'v3', served: true },
        { name: 'v1', served: true, storage: true, deprecated: true },
        { name: 'v2', served: true, deprecated: true },
        { name: 'v0', served: false },
    ] } };

    it('orders the badges storage first, then served, then deprecated (a deprecated storage version twice)', () => {
        expect(crdVersionBadges(crd).map(b => `${b.name}:${b.kind}`)).toEqual(['v1:storage', 'v3:served', 'v1:storage', 'v2:deprecated']);
        expect(parseVersionBadges(crdVersionBadgesText(crd))).toEqual(crdVersionBadges(crd));
        expect(crdVersionBadgesText({})).toBe('');
        expect(parseVersionBadges('not json')).toEqual([]);
    });

    it('sorts by the storage version name and "-" without one', () => {
        expect(crdSemantics.version.getValue(crd)).toBe('v1');
        expect(crdSemantics.version.getValue({ spec: { versions: [{ name: 'v1', served: true }] } })).toBe('-');
    });
});

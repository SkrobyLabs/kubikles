import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_LAYOUT, columnWidth, createLayoutStore, layoutKey, moveColumn, parseLayout, setColumn, visibleColumns } from './logLayout';
import { createLogReader, sampleLogs } from './structuredLogs';

const sample = sampleLogs([{ content: '{"level":"Info","msg":"ready","source":"Shop.Worker","service":"api","id":123}' }], 1, createLogReader({}));
const single = { pod: 'api-0', container: 'api' };

describe('log layouts', () => {
    it('honors timestamp defaults, includes changing Kubernetes sources and hides unspecified keys', () => {
        expect(visibleColumns(DEFAULT_LAYOUT, single, sample, true).map(c => c.key))
            .toEqual(['@time', '@level', '@message', '@source']);
        expect(visibleColumns(DEFAULT_LAYOUT, { allPods: true, allContainers: true }, sample, false).map(c => c.key))
            .toEqual(['@pod', '@container', '@level', '@message', '@source']);
        const mixed = { ...sample, services: new Set(['service-1', 'service-2']) };
        expect(visibleColumns(DEFAULT_LAYOUT, single, mixed, true).map(c => c.key)).toContain('service');
        expect(DEFAULT_LAYOUT.mode).toBe('raw');
    });

    it('preserves custom order, hidden positions and widths across sparse samples and reloads', () => {
        let layout = setColumn({ ...DEFAULT_LAYOUT, mode: 'columns', wrap: false }, 'id', { visible: true, width: 210 });
        layout = moveColumn(layout, 'id', '@message');
        layout = setColumn(layout, 'id', { visible: false });
        const restored = parseLayout(JSON.stringify(layout))!;
        expect(visibleColumns(restored, single, sample, false).map(c => c.key)).not.toContain('id');
        const shown = setColumn(restored, 'id', { visible: true });
        const columns = visibleColumns(shown, single, { ...sample, counts: new Map() }, false);
        expect(columns.map(c => c.key)).toEqual(['@level', 'id', '@message']);
        expect(columnWidth(columns[1])).toBe(210);
        expect(restored.wrap).toBe(false);
        expect(restored.mode).toBe('columns');
    });

    it('rejects corrupt preferences and refuses to hide Message or use unbounded widths', () => {
        for (const raw of ['', '[]', 'bad', '{}', '{"mode":"columns","columns":[null]}',
            '{"mode":"columns","columns":[{"key":"id"}]}',
            '{"mode":"stacked","columns":[{"key":"@message"},{"key":"@message"}]}']) {
            expect(parseLayout(raw)).toBeNull();
        }
        const restored = parseLayout('{"mode":"columns","columns":[{"key":"@message","visible":false,"width":99999}]}')!;
        expect(visibleColumns(restored, single, sample, false)).toHaveLength(1);
        expect(restored.columns[0].width).toBeUndefined();
    });

    it('isolates overrides, preserves the context default on override reset and saves no log values', () => {
        const data = new Map<string, string>();
        const storage = () => ({ getItem: (key: string) => data.get(key) ?? null,
            setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k) });
        const store = createLayoutStore(storage);
        const changed = vi.fn();
        const unsubscribe = store.subscribe(changed);
        const key = layoutKey('prod:eu');
        const workload = layoutKey('prod:eu', 'shop', 'api');
        store.set(key, { ...DEFAULT_LAYOUT, mode: 'stacked' });
        store.set(workload, setColumn(DEFAULT_LAYOUT, 'id', { visible: true }));
        expect(store.get(layoutKey('prod', 'eu:shop', 'api'))).toBeNull();
        expect(store.get(layoutKey('staging'))).toBeNull();
        expect(store.get(layoutKey('prod:eu', 'other', 'api'))).toBeNull();
        expect(changed).toHaveBeenCalledTimes(2);
        unsubscribe();
        expect(data.get(workload)).not.toMatch(/123|Shop\.Worker|ready/);
        const reopened = createLayoutStore(storage);
        expect(reopened.get(workload)?.columns.slice(-1)[0]?.key).toBe('id');
        reopened.set(workload, null);
        expect(reopened.get(workload)).toBeNull();
        expect(reopened.get(key)?.mode).toBe('stacked');
    });

    it('retains choices for the session when browser storage is denied', () => {
        const store = createLayoutStore(() => { throw new Error('denied'); });
        expect(store.get('test')).toBeNull();
        store.set('test', DEFAULT_LAYOUT);
        expect(store.get('test')).toBe(DEFAULT_LAYOUT);
    });
});

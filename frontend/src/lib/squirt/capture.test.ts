import { describe, expect, it } from 'vitest';
import { captureAt, listState, type ElementLike } from './capture';

function el(attrs: Record<string, string>, parent: ElementLike | null = null): ElementLike {
    return { getAttribute: (n: string) => attrs[n] ?? null, parentElement: parent };
}

describe('captureAt', () => {
    const main = el({ 'data-ks': 'main' });
    const list = el({ 'data-ks': 'list', 'data-ks-type': 'pods', 'data-ks-search': 'api', 'data-ks-sort': 'age:desc' }, main);
    const row = el({ 'data-ks': 'row', 'data-ks-uid': 'u1', 'data-ks-name': 'api-1', 'data-ks-ns': 'prod' }, list);
    const cell = el({}, row);

    it('takes a row of the main list with its list', () => {
        const c = captureAt(cell);
        expect(c.kind).toBe('row');
        if (c.kind !== 'row') return;
        expect(c.row).toEqual({ uid: 'u1', name: 'api-1', namespace: 'prod' });
        expect(c.list).toBe(list);
        expect(listState(c.list)).toEqual({ search: 'api', sort: { key: 'age', direction: 'desc' } });
    });

    it('takes the list when the pointer is on its header', () => {
        expect(captureAt(el({}, list)).kind).toBe('list');
    });

    it('takes the tab for a row inside a tab', () => {
        const tab = el({ 'data-ks': 'tab', 'data-ks-tab': 'details-deployment-ctx-prod/api' });
        const tabList = el({ 'data-ks': 'list', 'data-ks-type': 'pods' }, tab);
        const tabRow = el({ 'data-ks': 'row', 'data-ks-name': 'api-1' }, tabList);
        const c = captureAt(el({}, tabRow));
        expect(c).toMatchObject({ kind: 'tab', tabId: 'details-deployment-ctx-prod/api' });
    });

    it('takes contexts and menu items', () => {
        expect(captureAt(el({ 'data-ks': 'context', 'data-ks-context': 'prod' }))).toMatchObject({ kind: 'context', context: 'prod' });
        expect(captureAt(el({}, el({ 'data-ks': 'menu', 'data-ks-view': 'deployments' })))).toMatchObject({ kind: 'menu', view: 'deployments' });
    });

    it('falls back to the main pane and then to the app', () => {
        expect(captureAt(el({}, main)).kind).toBe('main');
        expect(captureAt(el({})).kind).toBe('app');
        expect(captureAt(null).kind).toBe('app');
    });
});

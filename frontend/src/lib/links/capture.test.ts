import { describe, expect, it } from 'vitest';
import { captureAt, listState, type ElementLike } from './capture';

function el(attrs: Record<string, string>, parent: ElementLike | null = null): ElementLike {
    return { getAttribute: (n: string) => attrs[n] ?? null, parentElement: parent };
}

describe('captureAt', () => {
    const main = el({ 'data-link': 'main' });
    const list = el({ 'data-link': 'list', 'data-link-type': 'pods', 'data-link-search': 'api', 'data-link-sort': 'age:desc' }, main);
    const row = el({ 'data-link': 'row', 'data-link-uid': 'u1', 'data-link-name': 'api-1', 'data-link-ns': 'prod' }, list);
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
        const tab = el({ 'data-link': 'tab', 'data-link-tab': 'details-deployment-ctx-prod/api' });
        const tabList = el({ 'data-link': 'list', 'data-link-type': 'pods' }, tab);
        const tabRow = el({ 'data-link': 'row', 'data-link-name': 'api-1' }, tabList);
        const c = captureAt(el({}, tabRow));
        expect(c).toMatchObject({ kind: 'tab', tabId: 'details-deployment-ctx-prod/api' });
    });

    it('takes contexts and menu items', () => {
        expect(captureAt(el({ 'data-link': 'context', 'data-link-context': 'prod' }))).toMatchObject({ kind: 'context', context: 'prod' });
        expect(captureAt(el({}, el({ 'data-link': 'menu', 'data-link-view': 'deployments' })))).toMatchObject({ kind: 'menu', view: 'deployments' });
    });

    it('falls back to the main pane and then to the app', () => {
        expect(captureAt(el({}, main)).kind).toBe('main');
        expect(captureAt(el({})).kind).toBe('app');
        expect(captureAt(null).kind).toBe('app');
    });
});

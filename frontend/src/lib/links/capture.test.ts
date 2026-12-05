import { describe, expect, it } from 'vitest';
import { captureAt, contextLinkAttrs, listLinkAttrs, listSort, LINK_ATTR, menuLinkAttrs, rowLinkAttrs, scopeSelector, tabLinkAttrs, type ElementLike } from './capture';

function el(attrs: Record<string, string>, parent: ElementLike | null = null): ElementLike {
    return { getAttribute: (n: string) => attrs[n] ?? null, parentElement: parent };
}

describe('captureAt', () => {
    const main = el({ 'data-link': 'main' });
    const list = el({ 'data-link': 'list', 'data-link-sort': 'age:desc' }, main);
    const row = el({ 'data-link': 'row', 'data-link-uid': 'u1', 'data-link-name': 'api-1', 'data-link-ns': 'prod' }, list);
    const cell = el({}, row);

    it('uses the attribute names that the components set', () => {
        expect(LINK_ATTR).toEqual({
            scope: 'data-link', uid: 'data-link-uid', name: 'data-link-name', namespace: 'data-link-ns',
            sort: 'data-link-sort', tab: 'data-link-tab', context: 'data-link-context', view: 'data-link-view',
        });
    });

    it('takes a row of the main list with its list', () => {
        const c = captureAt(cell);
        expect(c.kind).toBe('row');
        if (c.kind !== 'row') return;
        expect(c.row).toEqual({ uid: 'u1', name: 'api-1', namespace: 'prod' });
        expect(c.list).toBe(list);
        expect(listSort(c.list)).toEqual({ key: 'age', direction: 'desc' });
    });

    it('takes the list when the pointer is on its header', () => {
        expect(captureAt(el({}, list)).kind).toBe('list');
    });

    it('takes the list for a row without a name, and the main pane for a row without a list', () => {
        expect(captureAt(el({ 'data-link': 'row' }, list))).toMatchObject({ kind: 'list', el: list });
        expect(captureAt(el({ 'data-link': 'row', 'data-link-name': '' }, main)).kind).toBe('main');
    });

    it('takes the tab for a row or a list inside a tab', () => {
        const tab = el({ 'data-link': 'tab', 'data-link-tab': 'details-deployment-ctx-prod/api' });
        const tabList = el({ 'data-link': 'list' }, tab);
        const tabRow = el({ 'data-link': 'row', 'data-link-name': 'api-1' }, tabList);
        expect(captureAt(el({}, tabRow))).toMatchObject({ kind: 'tab', tabId: 'details-deployment-ctx-prod/api' });
        expect(captureAt(el({}, tabList))).toMatchObject({ kind: 'tab', tabId: 'details-deployment-ctx-prod/api' });
    });

    it('does not take scopes without their value', () => {
        expect(captureAt(el({ 'data-link': 'tab' })).kind).toBe('app');
        expect(captureAt(el({ 'data-link': 'context' })).kind).toBe('app');
        expect(captureAt(el({ 'data-link': 'menu' })).kind).toBe('app');
        expect(captureAt(el({ 'data-link': 'unknown' })).kind).toBe('app');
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

describe('listSort', () => {
    it('reads key and direction, and defaults to ascending', () => {
        expect(listSort(el({ 'data-link-sort': 'metadata.name:asc' }))).toEqual({ key: 'metadata.name', direction: 'asc' });
        expect(listSort(el({ 'data-link-sort': 'age' }))).toEqual({ key: 'age', direction: 'asc' });
        expect(listSort(el({ 'data-link-sort': 'age:sideways' }))).toEqual({ key: 'age', direction: 'asc' });
        expect(listSort(el({ 'data-link-sort': ':desc' }))).toEqual({ key: ':desc', direction: 'asc' });
        expect(listSort(el({}))).toBeUndefined();
        expect(listSort(null)).toBeUndefined();
    });
});

describe('markers', () => {
    const fromAttrs = (attrs: Record<string, string | undefined> | null, parent: ElementLike | null = null): ElementLike =>
        el(Object.fromEntries(Object.entries(attrs ?? {}).filter(([, v]) => v !== undefined)) as Record<string, string>, parent);

    it('writes row and list markers that capture reads back', () => {
        const list = fromAttrs(listLinkAttrs({ key: 'age', direction: 'desc' }), el({ 'data-link': 'main' }));
        const row = fromAttrs(rowLinkAttrs({ uid: 'u1', name: 'api-0', namespace: 'web' }), list);
        const c = captureAt(el({}, row));
        expect(c).toMatchObject({ kind: 'row', row: { uid: 'u1', name: 'api-0', namespace: 'web' } });
        expect(listSort(c.kind === 'row' ? c.list : null)).toEqual({ key: 'age', direction: 'desc' });
    });

    it('marks no row without a name, and leaves empty values out', () => {
        expect(rowLinkAttrs({ uid: 'u1' })).toBeNull();
        expect(rowLinkAttrs(undefined)).toBeNull();
        expect(rowLinkAttrs({ name: 'n' })).toEqual({ 'data-link': 'row', 'data-link-uid': undefined, 'data-link-name': 'n', 'data-link-ns': undefined });
        expect(listLinkAttrs({ key: null, direction: 'asc' })['data-link-sort']).toBe('');
    });
});

describe('scope markers and selectors', () => {
    it('builds the attributes capture reads', () => {
        expect(captureAt(el(tabLinkAttrs('logs-ctx-web/api')))).toMatchObject({ kind: 'tab', tabId: 'logs-ctx-web/api' });
        expect(captureAt(el(contextLinkAttrs('prod')))).toMatchObject({ kind: 'context', context: 'prod' });
        expect(captureAt(el(menuLinkAttrs('pods')))).toMatchObject({ kind: 'menu', view: 'pods' });
    });

    it('quotes values in selectors', () => {
        expect(scopeSelector('main')).toBe('[data-link="main"]');
        expect(scopeSelector('tab', 'a"b\\c')).toBe('[data-link="tab"][data-link-tab="a\\"b\\\\c"]');
        expect(scopeSelector('context', 'x\ny')).toBe('[data-link="context"][data-link-context="x\\a y"]');
    });
});

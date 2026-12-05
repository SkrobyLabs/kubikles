/**
 * Decides what the pointer points at. Share scopes are marked in the DOM with data-link:
 *
 *   row      a row of a list:       data-link-uid, data-link-name, data-link-ns
 *   list     a resource list:       data-link-type, data-link-search, data-link-sort ("key:asc")
 *   tab      a bottom tab (header or content): data-link-tab
 *   context  a context (dropdown option or the selector): data-link-context
 *   menu     a sidebar menu item:   data-link-view
 *   main     the main view pane
 *
 * The innermost scope wins, with one exception: a row inside a tab is part of that tab, because
 * a link to a row only means something for the list of the main view.
 */

export interface ElementLike {
    getAttribute(name: string): string | null;
    parentElement: ElementLike | null;
}

export interface CapturedRow {
    uid?: string;
    name: string;
    namespace?: string;
}

export type Captured<E extends ElementLike = ElementLike> =
    | { kind: 'row'; el: E; row: CapturedRow; list: E | null }
    | { kind: 'list'; el: E }
    | { kind: 'tab'; el: E; tabId: string }
    | { kind: 'context'; el: E; context: string }
    | { kind: 'menu'; el: E; view: string }
    | { kind: 'main'; el: E }
    | { kind: 'app'; el: E | null };

function scopes<E extends ElementLike>(start: E | null): E[] {
    const out: E[] = [];
    for (let el: ElementLike | null = start; el; el = el.parentElement) {
        if (el.getAttribute('data-link')) out.push(el as E);
    }
    return out;
}

export function captureAt<E extends ElementLike>(start: E | null): Captured<E> {
    const chain = scopes(start);
    const inner = chain[0];
    if (!inner) return { kind: 'app', el: null };
    const type = inner.getAttribute('data-link');
    const enclosingTab = chain.find(el => el.getAttribute('data-link') === 'tab');
    switch (type) {
        case 'context': {
            const context = inner.getAttribute('data-link-context');
            return context ? { kind: 'context', el: inner, context } : { kind: 'app', el: inner };
        }
        case 'menu': {
            const view = inner.getAttribute('data-link-view');
            return view ? { kind: 'menu', el: inner, view } : { kind: 'app', el: inner };
        }
        case 'tab':
            return { kind: 'tab', el: inner, tabId: inner.getAttribute('data-link-tab') || '' };
        case 'row': {
            if (enclosingTab) return { kind: 'tab', el: enclosingTab, tabId: enclosingTab.getAttribute('data-link-tab') || '' };
            const name = inner.getAttribute('data-link-name');
            const list = chain.find(el => el.getAttribute('data-link') === 'list') ?? null;
            if (!name) return list ? { kind: 'list', el: list } : { kind: 'main', el: inner };
            const row: CapturedRow = { name };
            const uid = inner.getAttribute('data-link-uid');
            if (uid) row.uid = uid;
            const ns = inner.getAttribute('data-link-ns');
            if (ns) row.namespace = ns;
            return { kind: 'row', el: inner, row, list };
        }
        case 'list':
            if (enclosingTab) return { kind: 'tab', el: enclosingTab, tabId: enclosingTab.getAttribute('data-link-tab') || '' };
            return { kind: 'list', el: inner };
        case 'main':
            return { kind: 'main', el: inner };
        default:
            return { kind: 'app', el: inner };
    }
}

/** List state from the data-link attributes of a list element. */
export function listState(list: ElementLike | null): { search?: string; sort?: { key: string; direction: 'asc' | 'desc' } } {
    if (!list) return {};
    const out: { search?: string; sort?: { key: string; direction: 'asc' | 'desc' } } = {};
    const search = list.getAttribute('data-link-search');
    if (search) out.search = search;
    const sort = list.getAttribute('data-link-sort');
    if (sort) {
        const i = sort.lastIndexOf(':');
        const key = i > 0 ? sort.slice(0, i) : sort;
        const dir = i > 0 ? sort.slice(i + 1) : 'asc';
        if (key) out.sort = { key, direction: dir === 'desc' ? 'desc' : 'asc' };
    }
    return out;
}

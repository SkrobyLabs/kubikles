/**
 * Decides what the pointer or the keyboard focus points at. Link scopes are marked in the DOM
 * with the attributes in LINK_ATTR:
 *
 *   row      a row of a list:       uid, name, ns
 *   list     a resource list:       sort ("key:asc")
 *   tab      a bottom tab (header or content): tab
 *   context  a context (dropdown option or the selector): context
 *   menu     a sidebar menu item:   view
 *   main     the main view pane
 *
 * The innermost scope wins, with one exception: a row or list inside a tab is part of that tab,
 * because a link to a row only means something for the list of the main view.
 */

/** The DOM attributes that mark link scopes. Components set them; capture reads them. */
export const LINK_ATTR = Object.freeze({
    scope: 'data-link',
    uid: 'data-link-uid',
    name: 'data-link-name',
    namespace: 'data-link-ns',
    sort: 'data-link-sort',
    tab: 'data-link-tab',
    context: 'data-link-context',
    view: 'data-link-view',
} as const);

export type LinkScope = 'row' | 'list' | 'tab' | 'context' | 'menu' | 'main';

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

const scopeOf = (el: ElementLike) => el.getAttribute(LINK_ATTR.scope);

function scopes<E extends ElementLike>(start: E | null): E[] {
    const out: E[] = [];
    for (let el: ElementLike | null = start; el; el = el.parentElement) {
        if (scopeOf(el)) out.push(el as E);
    }
    return out;
}

function tabOf<E extends ElementLike>(el: E): Captured<E> {
    const tabId = el.getAttribute(LINK_ATTR.tab);
    return tabId ? { kind: 'tab', el, tabId } : { kind: 'app', el };
}

export function captureAt<E extends ElementLike>(start: E | null): Captured<E> {
    const chain = scopes(start);
    const inner = chain[0];
    if (!inner) return { kind: 'app', el: null };
    const enclosingTab = chain.find(el => scopeOf(el) === 'tab');
    switch (scopeOf(inner)) {
        case 'context': {
            const context = inner.getAttribute(LINK_ATTR.context);
            return context ? { kind: 'context', el: inner, context } : { kind: 'app', el: inner };
        }
        case 'menu': {
            const view = inner.getAttribute(LINK_ATTR.view);
            return view ? { kind: 'menu', el: inner, view } : { kind: 'app', el: inner };
        }
        case 'tab':
            return tabOf(inner);
        case 'row': {
            if (enclosingTab) return tabOf(enclosingTab);
            const list = chain.find(el => scopeOf(el) === 'list') ?? null;
            const name = inner.getAttribute(LINK_ATTR.name);
            if (!name) return list ? { kind: 'list', el: list } : { kind: 'main', el: inner };
            const row: CapturedRow = { name };
            const uid = inner.getAttribute(LINK_ATTR.uid);
            if (uid) row.uid = uid;
            const ns = inner.getAttribute(LINK_ATTR.namespace);
            if (ns) row.namespace = ns;
            return { kind: 'row', el: inner, row, list };
        }
        case 'list':
            if (enclosingTab) return tabOf(enclosingTab);
            return { kind: 'list', el: inner };
        case 'main':
            return { kind: 'main', el: inner };
        default:
            return { kind: 'app', el: inner };
    }
}

/** The sort of a list element (its LINK_ATTR.sort value "key:asc" or "key:desc"). */
export function listSort(list: ElementLike | null): { key: string; direction: 'asc' | 'desc' } | undefined {
    const raw = list?.getAttribute(LINK_ATTR.sort);
    if (!raw) return undefined;
    const i = raw.lastIndexOf(':');
    const key = i > 0 ? raw.slice(0, i) : raw;
    const dir = i > 0 ? raw.slice(i + 1) : 'asc';
    return key ? { key, direction: dir === 'desc' ? 'desc' : 'asc' } : undefined;
}

/** The markers of a list row. Undefined values leave the attribute out. */
export function rowLinkAttrs(meta: { uid?: string; name?: string; namespace?: string } | null | undefined): Record<string, string | undefined> | null {
    if (!meta?.name) return null;
    return {
        [LINK_ATTR.scope]: 'row',
        [LINK_ATTR.uid]: meta.uid || undefined,
        [LINK_ATTR.name]: meta.name,
        [LINK_ATTR.namespace]: meta.namespace || undefined,
    };
}

/** The markers of a resource list, with its sort. */
export function listLinkAttrs(sort: { key: string | null; direction: string }): Record<string, string> {
    return {
        [LINK_ATTR.scope]: 'list',
        [LINK_ATTR.sort]: sort.key ? `${sort.key}:${sort.direction === 'desc' ? 'desc' : 'asc'}` : '',
    };
}

export const mainLinkAttrs = Object.freeze({ [LINK_ATTR.scope]: 'main' });

export function tabLinkAttrs(tabId: string): Record<string, string> {
    return { [LINK_ATTR.scope]: 'tab', [LINK_ATTR.tab]: tabId };
}

export function contextLinkAttrs(context: string): Record<string, string> {
    return { [LINK_ATTR.scope]: 'context', [LINK_ATTR.context]: context };
}

export function menuLinkAttrs(view: string): Record<string, string> {
    return { [LINK_ATTR.scope]: 'menu', [LINK_ATTR.view]: view };
}

/** A CSS selector for a scope, optionally with a value: scopeSelector('tab', id). */
export function scopeSelector(scope: LinkScope, value?: string): string {
    const base = `[${LINK_ATTR.scope}="${scope}"]`;
    if (value === undefined) return base;
    const attr = scope === 'tab' ? LINK_ATTR.tab : scope === 'context' ? LINK_ATTR.context : scope === 'menu' ? LINK_ATTR.view : LINK_ATTR.name;
    // Inside a quoted attribute value only quotes, backslashes and line breaks need escapes.
    const quoted = value.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\a ');
    return `${base}[${attr}="${quoted}"]`;
}

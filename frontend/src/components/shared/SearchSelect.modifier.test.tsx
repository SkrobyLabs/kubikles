import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Renders SearchSelect as a plain function with simple hook stand-ins, then drives
// the returned element tree (the frontend tests run without a DOM).
const harness = vi.hoisted(() => ({
    states: [] as any[], refs: [] as any[], effects: [] as Array<() => any>, cleanups: [] as Array<() => void>,
    stateIndex: 0, refIndex: 0,
}));
vi.mock('react', async importOriginal => ({
    ...await importOriginal<typeof import('react')>(),
    useState: (initial: any) => {
        const index = harness.stateIndex++;
        if (!(index in harness.states)) harness.states[index] = typeof initial === 'function' ? initial() : initial;
        return [harness.states[index], (next: any) => {
            harness.states[index] = typeof next === 'function' ? next(harness.states[index]) : next;
        }];
    },
    useRef: (initial: any) => harness.refs[harness.refIndex++] ||= { current: initial },
    useCallback: (callback: any) => callback,
    useMemo: (factory: any) => factory(),
    useEffect: (effect: () => any) => harness.effects.push(effect),
    useLayoutEffect: (effect: () => any) => harness.effects.push(effect),
}));
import SearchSelect from './SearchSelect';

const listeners = new Map<string, (event: any) => void>();

function render(props: any) {
    harness.stateIndex = 0;
    harness.refIndex = 0;
    harness.effects = [];
    const tree = SearchSelect(props);
    harness.cleanups.forEach(cleanup => cleanup());
    harness.cleanups = harness.effects.map(effect => effect()).filter(Boolean);
    return tree;
}

function findAll(node: any, match: (el: any) => boolean, out: any[] = []): any[] {
    if (Array.isArray(node)) {
        node.forEach(child => findAll(child, match, out));
    } else if (node && typeof node === 'object' && node.props) {
        if (match(node)) out.push(node);
        findAll(node.props.children, match, out);
    }
    return out;
}

const options = (tree: any) => findAll(tree, el => el.type === 'div' && typeof el.props.onClick === 'function' && !!el.key);
const option = (tree: any, value: string) => options(tree).find(el => el.key === value);
const hasAddIcon = (el: any) => findAll(el, child => child.props?.['data-testid'] === 'search-select-add-icon').length > 0;
const click = { ctrlKey: false, shiftKey: false, preventDefault: vi.fn() };

function open(props: any) {
    const closed = render(props);
    findAll(closed, el => el.type === 'button')[0].props.onClick();
    return render(props);
}

describe('SearchSelect modifier selection', () => {
    beforeEach(() => {
        harness.states = [];
        harness.refs = [];
        harness.cleanups = [];
        listeners.clear();
        vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
        vi.stubGlobal('window', {
            addEventListener: (name: string, fn: any) => listeners.set(name, fn),
            removeEventListener: (name: string) => listeners.delete(name),
        });
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('keeps the default behaviour without onModifierSelect: Ctrl and Shift clicks call onChange', () => {
        const onChange = vi.fn();
        const props = { options: ['dev', 'prod'], value: 'dev', onChange };
        let tree = open(props);
        option(tree, 'prod').props.onClick({ ...click, ctrlKey: true });
        expect(onChange).toHaveBeenCalledWith('prod');

        tree = open(props);
        option(tree, 'prod').props.onClick({ ...click, shiftKey: true });
        expect(onChange).toHaveBeenCalledTimes(2);
        expect(option(tree, 'prod').props.onContextMenu).toBeUndefined();
        expect(listeners.size).toBe(0);
    });

    it('a plain click calls onChange, not onModifierSelect', () => {
        const onChange = vi.fn();
        const onModifierSelect = vi.fn();
        const tree = open({ options: ['dev', 'prod'], value: 'dev', onChange, onModifierSelect });
        option(tree, 'prod').props.onClick(click);
        expect(onChange).toHaveBeenCalledWith('prod');
        expect(onModifierSelect).not.toHaveBeenCalled();
    });

    it.each([['ctrlKey'], ['shiftKey']])('a click with %s calls onModifierSelect and closes the list', (key) => {
        const onChange = vi.fn();
        const onModifierSelect = vi.fn();
        const props = { options: ['dev', 'prod'], value: 'dev', onChange, onModifierSelect };
        let tree = open(props);
        option(tree, 'prod').props.onClick({ ...click, [key]: true });
        expect(onModifierSelect).toHaveBeenCalledWith('prod');
        expect(onChange).not.toHaveBeenCalled();
        tree = render(props);
        expect(options(tree)).toHaveLength(0);
    });

    it('treats a Ctrl+click that arrives as contextmenu (macOS) as an add', () => {
        const onModifierSelect = vi.fn();
        const tree = open({ options: ['dev', 'prod'], value: 'dev', onChange: vi.fn(), onModifierSelect });
        const event = { ...click, ctrlKey: true, preventDefault: vi.fn() };
        option(tree, 'prod').props.onContextMenu(event);
        expect(onModifierSelect).toHaveBeenCalledWith('prod');
        expect(event.preventDefault).toHaveBeenCalled();
    });

    it('ignores a plain right click', () => {
        const onModifierSelect = vi.fn();
        const tree = open({ options: ['dev', 'prod'], value: 'dev', onChange: vi.fn(), onModifierSelect });
        option(tree, 'prod').props.onContextMenu({ ...click });
        expect(onModifierSelect).not.toHaveBeenCalled();
    });

    it('shows the add icon on the hovered option only while Ctrl or Shift is held', () => {
        const props = { options: ['dev', 'prod'], value: 'dev', onChange: vi.fn(), onModifierSelect: vi.fn() };
        let tree = open(props);
        option(tree, 'prod').props.onMouseEnter({ ...click });
        tree = render(props);
        expect(hasAddIcon(option(tree, 'prod'))).toBe(false);

        listeners.get('keydown')!({ ctrlKey: true, shiftKey: false });
        tree = render(props);
        expect(hasAddIcon(option(tree, 'prod'))).toBe(true);
        expect(hasAddIcon(option(tree, 'dev'))).toBe(false);

        listeners.get('keyup')!({ ctrlKey: false, shiftKey: false });
        tree = render(props);
        expect(hasAddIcon(option(tree, 'prod'))).toBe(false);

        option(tree, 'dev').props.onMouseMove({ ...click, shiftKey: true });
        option(tree, 'dev').props.onMouseEnter({ ...click, shiftKey: true });
        tree = render(props);
        expect(hasAddIcon(option(tree, 'dev'))).toBe(true);
    });

    it('is ignored for multi-select lists', () => {
        const onChange = vi.fn();
        const onModifierSelect = vi.fn();
        const tree = open({ options: ['a', 'b'], value: ['a'], onChange, onModifierSelect, multiSelect: true });
        option(tree, 'b').props.onClick({ ...click, ctrlKey: true });
        expect(onModifierSelect).not.toHaveBeenCalled();
        expect(onChange).toHaveBeenCalledWith(['a', 'b']);
    });
});

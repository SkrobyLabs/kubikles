import { describe, expect, it } from 'vitest';
import { clipBox, focusUnlessTyping, shimmerRefFor, toOverlayBox } from './shimmer';

describe('clipBox', () => {
    const row = { left: 0, top: 100, right: 800, bottom: 136 };

    it('keeps a box that is fully inside its panes', () => {
        expect(clipBox(row, [{ left: 0, top: 0, right: 1000, bottom: 500 }])).toEqual(row);
    });

    it('cuts the part under the edge of a scroll pane', () => {
        expect(clipBox(row, [{ left: 0, top: 120, right: 600, bottom: 500 }])).toEqual({ left: 0, top: 120, right: 600, bottom: 136 });
    });

    it('applies every pane, innermost and outermost', () => {
        const panes = [{ left: 0, top: 0, right: 700, bottom: 500 }, { left: 50, top: 0, right: 1000, bottom: 500 }];
        expect(clipBox(row, panes)).toEqual({ left: 50, top: 100, right: 700, bottom: 136 });
    });

    it('reports a box scrolled out of view as hidden', () => {
        expect(clipBox(row, [{ left: 0, top: 200, right: 1000, bottom: 500 }])).toBeNull();
        expect(clipBox(row, [{ left: 0, top: 135.5, right: 1000, bottom: 500 }])).toBeNull();
    });
});

describe('toOverlayBox', () => {
    const box = { left: 110, top: 220, right: 310, bottom: 260 };

    it('keeps viewport coordinates when nothing is zoomed', () => {
        expect(toOverlayBox(box, { left: 0, top: 0, right: 100, bottom: 100 }, 100)).toEqual(box);
    });

    it('divides by the measured scale of a zoomed overlay', () => {
        // The overlay measures 125 px for 100 CSS px: a zoom of 1.25 that the rect includes.
        expect(toOverlayBox(box, { left: 0, top: 0, right: 125, bottom: 125 }, 100)).toEqual({ left: 88, top: 176, right: 248, bottom: 208 });
    });

    it('subtracts the origin of an offset overlay', () => {
        expect(toOverlayBox(box, { left: 10, top: 20, right: 110, bottom: 120 }, 100)).toEqual({ left: 100, top: 200, right: 300, bottom: 240 });
    });
});

describe('shimmerRefFor', () => {
    it('gives the same callback for one request and a new one for the next', () => {
        const a = shimmerRefFor(1);
        expect(shimmerRefFor(1)).toBe(a);
        expect(shimmerRefFor(2)).not.toBe(a);
    });
});

describe('focusUnlessTyping', () => {
    // A stand-in for the DOM: the test environment has none.
    function withActive(active: { closest: (sel: string) => unknown } | null, run: () => void): void {
        const g = globalThis as { document?: unknown };
        const saved = g.document;
        const body = { closest: () => null };
        g.document = { activeElement: active ?? body, body };
        try {
            run();
        } finally {
            g.document = saved;
        }
    }
    const target = () => {
        const calls: unknown[] = [];
        return { el: { focus: (opts: unknown) => calls.push(opts) } as unknown as Element, calls };
    };

    it('moves the focus without a scroll when nothing has it', () => {
        const t = target();
        withActive(null, () => focusUnlessTyping(t.el));
        expect(t.calls).toEqual([{ preventScroll: true }]);
    });

    it('leaves the focus in a field, an editor or a terminal', () => {
        const t = target();
        withActive({ closest: (sel: string) => (sel.includes('.xterm') ? {} : null) }, () => focusUnlessTyping(t.el));
        expect(t.calls).toEqual([]);
    });

    it('takes the focus from a button', () => {
        const t = target();
        withActive({ closest: () => null }, () => focusUnlessTyping(t.el));
        expect(t.calls).toHaveLength(1);
    });
});

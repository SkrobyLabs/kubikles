import { describe, expect, it } from 'vitest';
import { clipBox } from './squirtUi';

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

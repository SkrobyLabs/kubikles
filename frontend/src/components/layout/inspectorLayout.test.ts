import { describe, expect, it } from 'vitest';
import { defaultInspector, inspectorLayout } from './inspectorLayout';

describe('inspector layout', () => {
    it('budgets both panes in the remaining workspace after navigation and zoom', () => {
        for (const height of [320, 380, 651, 652, 816, 819, 820, 1024]) {
            for (const width of [360, 639, 640, 848, 1023, 1024, 1382]) {
                for (const ratio of [5, 42, 96]) {
                    const { layout, size, total } = inspectorLayout(width, height, { dock: 'auto', side: ratio, below: ratio }, 'inspect');
                    if (layout === 'side') {
                        expect(size).toBeGreaterThanOrEqual(416);
                        expect(total - size).toBeGreaterThanOrEqual(536);
                    } else if (layout === 'below') {
                        expect(size).toBeGreaterThanOrEqual(318);
                        expect(total - size).toBeGreaterThanOrEqual(288);
                    } else {
                        expect(width < 1024 || height < 380).toBe(true);
                        expect(width < 640 || height < 820).toBe(true);
                    }
                }
            }
        }
    });

    it('respects a chosen dock, with a fallback for short or narrow windows', () => {
        const below = { ...defaultInspector, dock: 'below' as const };
        expect(inspectorLayout(1200, 880, defaultInspector, 'inspect').layout).toBe('side');
        expect(inspectorLayout(1200, 880, below, 'inspect').layout).toBe('below');
        expect(inspectorLayout(1200, 550, below, 'inspect').layout).toBe('side');
        expect(inspectorLayout(820, 722, defaultInspector, 'inspect').layout).toBe('full');
        expect(inspectorLayout(820, 722, below, 'inspect').layout).toBe('below');
        expect(inspectorLayout(760, 880, defaultInspector, 'inspect').layout).toBe('below');
        expect(inspectorLayout(620, 880, below, 'inspect').layout).toBe('full');
        expect(inspectorLayout(520, 620, below, 'list').layout).toBe('list');
        expect(inspectorLayout(1440, 900, below, 'full').layout).toBe('full');
    });
});

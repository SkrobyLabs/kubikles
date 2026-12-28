import { expect, type Locator, type Page } from '@playwright/test';

export async function sizeWorkspace(page: Page, width: number, height: number, zoom: number) {
    await page.setViewportSize({ width, height });
    await page.evaluate(detail => window.dispatchEvent(new CustomEvent('zoom:apply', { detail })), zoom);
    await expect.poll(() => page.evaluate(() => Number(document.body.style.zoom))).toBe(zoom);
}

// A visible element may be behind another layer or cropped by a scrollport.
// Check the painted area before a Playwright click can scroll it into view.
export async function expectReachable(control: Locator) {
    await expect(control).toBeVisible();
    await expect.poll(() => control.evaluate(el => {
        const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
        if (left < -1 || top < -1 || right > innerWidth + 1 || bottom > innerHeight + 1) return 'outside viewport';
        const x = Math.min(width / 2, 12), y = Math.min(height / 2, 12);
        for (const [a, b] of [[left+x, top+y], [right-x, bottom-y], [left+x, bottom-y], [right-x, top+y]]) {
            const hit = document.elementFromPoint(a, b);
            if (!el.contains(hit)) return `covered at ${a}, ${b} by ${hit?.tagName}.${hit?.className}`;
        }
        return 'reachable';
    }), { message: String(control) }).toBe('reachable');
}

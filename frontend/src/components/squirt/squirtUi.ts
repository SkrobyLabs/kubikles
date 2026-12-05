/** Shortcut and visual feedback of Kubikles links. */

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');

/** Cmd+Shift+L on macOS, Ctrl+Shift+L elsewhere ("L" for link). The physical key, any layout. */
export function isShareShortcut(e: KeyboardEvent): boolean {
    const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    return mod && e.shiftKey && !e.altKey && e.code === 'KeyL';
}

export const SHARE_SHORTCUT_LABEL = IS_MAC ? '⌘⇧L' : 'Ctrl+Shift+L';

/** How long the shimmer of a linked element lasts. */
export const SHIMMER_MS = 1800;
const MIN_RADIUS_PX = 6;

export interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

/** The part of a box inside every clip box, or null when less than a pixel of it is visible. */
export function clipBox(box: Box, clips: Box[]): Box | null {
    let { left, top, right, bottom } = box;
    for (const c of clips) {
        left = Math.max(left, c.left);
        top = Math.max(top, c.top);
        right = Math.min(right, c.right);
        bottom = Math.min(bottom, c.bottom);
    }
    return right - left >= 1 && bottom - top >= 1 ? { left, top, right, bottom } : null;
}

// Ancestors that clip what they hold (scroll panes, overflow hidden).
function clippingAncestors(el: Element): Element[] {
    const out: Element[] = [];
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.overflowX !== 'visible' || s.overflowY !== 'visible') out.push(p);
    }
    return out;
}

// The running shimmer of an element, so a second one restarts it.
const running = new WeakMap<Element, () => void>();

/**
 * Shimmers an element: a fill that breathes and a light that sweeps along its edges, for about
 * two seconds. It is an overlay on top of the element, because table rows cannot hold one. The
 * overlay follows the element while its pane scrolls, is clipped to that pane, and goes away
 * early when the element leaves the DOM.
 */
export function shimmerElement(el: Element | null | undefined, durationMs = SHIMMER_MS): void {
    if (!el || !el.isConnected || typeof document === 'undefined') return;
    running.get(el)?.();

    const overlay = document.createElement('div');
    overlay.className = 'kubikles-shimmer';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.setProperty('--ks-shimmer-ms', `${durationMs}ms`);
    const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    overlay.style.borderRadius = `${Math.max(radius, MIN_RADIUS_PX)}px`;
    const fill = document.createElement('div');
    fill.className = 'kubikles-shimmer-fill';
    const ring = document.createElement('div');
    ring.className = 'kubikles-shimmer-ring';
    overlay.append(fill, ring);
    document.body.appendChild(overlay);

    const clips = clippingAncestors(el);
    let frame = 0;
    let timer = 0;
    const stop = () => {
        cancelAnimationFrame(frame);
        window.clearTimeout(timer);
        overlay.remove();
        if (running.get(el) === stop) running.delete(el);
    };
    const place = () => {
        if (!el.isConnected) {
            stop();
            return;
        }
        const box = clipBox(el.getBoundingClientRect(), clips.map(c => c.getBoundingClientRect()));
        if (box) {
            overlay.style.visibility = '';
            overlay.style.transform = `translate(${box.left}px, ${box.top}px)`;
            overlay.style.width = `${box.right - box.left}px`;
            overlay.style.height = `${box.bottom - box.top}px`;
        } else {
            overlay.style.visibility = 'hidden';
        }
        frame = requestAnimationFrame(place);
    };
    timer = window.setTimeout(stop, durationMs + 50);
    running.set(el, stop);
    place();
}

/** Ref callback that shimmers an element when it mounts (or when the ref is attached). */
export function shimmerRef(el: Element | null): void {
    if (el) shimmerElement(el);
}

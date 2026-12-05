/**
 * Shimmer: a short visual mark on an element. A fill breathes and a light sweeps along the edges
 * for about two seconds. Kubikles links use it to show what was copied and where a link arrived.
 */

/** How long a shimmer lasts. */
export const SHIMMER_MS = 1800;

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

/**
 * Maps a viewport box to the coordinates of the overlay. origin is the box the overlay has at
 * translate(0, 0) with a width and height of probe pixels. A CSS zoom on an ancestor scales the
 * overlay, and browsers disagree on whether getBoundingClientRect includes that zoom, so the
 * scale comes from a measurement and not from the zoom value.
 */
export function toOverlayBox(box: Box, origin: Box, probe: number): Box {
    const sx = (origin.right - origin.left) / probe || 1;
    const sy = (origin.bottom - origin.top) / probe || 1;
    return {
        left: (box.left - origin.left) / sx,
        top: (box.top - origin.top) / sy,
        right: (box.right - origin.left) / sx,
        bottom: (box.bottom - origin.top) / sy,
    };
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

// A table row scrolls under the sticky header of its table: the header hides the top of the pane.
function stickyHeaderBottom(el: Element): number | null {
    const head = el.closest('table')?.querySelector(':scope > thead');
    if (!head || getComputedStyle(head).position !== 'sticky') return null;
    return head.getBoundingClientRect().bottom;
}

// The running shimmer of an element, so a second one restarts it.
const running = new WeakMap<Element, () => void>();
const PROBE_PX = 100;
/**
 * Frames without a move after which the overlay checks less often (every STILL_POLL_MS). A scroll
 * or a resize brings back a check on each frame at once; the slow check still catches a row that
 * a list update moves or removes.
 */
const STABLE_FRAMES = 8;
const STILL_POLL_MS = 120;

/**
 * Shimmers an element. The shimmer is an overlay on top of the element, because table rows cannot
 * hold one. The overlay follows the element while its pane scrolls, is clipped to that pane and
 * to the sticky header of its table, and goes away early when the element leaves the DOM. It
 * takes no pointer events and screen readers ignore it.
 */
export function shimmerElement(el: Element | null | undefined, durationMs = SHIMMER_MS): void {
    if (typeof document === 'undefined' || !el || !el.isConnected) return;
    running.get(el)?.();

    const overlay = document.createElement('div');
    overlay.className = 'kubikles-shimmer';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.setProperty('--kubikles-shimmer-ms', `${durationMs}ms`);
    overlay.style.borderRadius = getComputedStyle(el).borderRadius;
    const fill = document.createElement('div');
    fill.className = 'kubikles-shimmer-fill';
    const ring = document.createElement('div');
    ring.className = 'kubikles-shimmer-ring';
    overlay.append(fill, ring);
    document.body.appendChild(overlay);

    // Calibrate once: the box of the overlay at the origin with a known size.
    overlay.style.width = `${PROBE_PX}px`;
    overlay.style.height = `${PROBE_PX}px`;
    const origin = overlay.getBoundingClientRect();

    const clips = clippingAncestors(el);
    let frame = 0;
    let poll = 0;
    let timer = 0;
    let last = '';
    let still = 0;
    const stop = () => {
        cancelAnimationFrame(frame);
        frame = 0;
        window.clearTimeout(poll);
        window.clearTimeout(timer);
        window.removeEventListener('scroll', wake, true);
        window.removeEventListener('resize', wake);
        overlay.remove();
        if (running.get(el) === stop) running.delete(el);
    };
    // A scroll in any pane (capture phase) or a window resize can move the element again.
    const wake = () => {
        still = 0;
        if (frame) return;
        window.clearTimeout(poll);
        poll = 0;
        frame = requestAnimationFrame(place);
    };
    const place = () => {
        if (!el.isConnected) {
            stop();
            return;
        }
        const clipBoxes: Box[] = clips.map(c => c.getBoundingClientRect());
        const headerBottom = stickyHeaderBottom(el);
        if (headerBottom !== null) clipBoxes.push({ left: -Infinity, top: headerBottom, right: Infinity, bottom: Infinity });
        const rect = el.getBoundingClientRect();
        const box = clipBox(rect, clipBoxes);
        // The outer glow spills past a clipped edge onto other UI, so a clipped box has none.
        const clipped = !!box && (box.top > rect.top + 0.5 || box.bottom < rect.bottom - 0.5 || box.left > rect.left + 0.5 || box.right < rect.right - 0.5);
        const at = box ? toOverlayBox(box, origin, PROBE_PX) : null;
        const key = at ? `${at.left},${at.top},${at.right},${at.bottom},${clipped}` : 'hidden';
        if (key === last) {
            still++;
        } else {
            still = 0;
            last = key;
            if (at) {
                overlay.style.visibility = '';
                overlay.style.transform = `translate(${at.left}px, ${at.top}px)`;
                overlay.style.width = `${at.right - at.left}px`;
                overlay.style.height = `${at.bottom - at.top}px`;
                overlay.classList.toggle('kubikles-shimmer-clipped', clipped);
            } else {
                overlay.style.visibility = 'hidden';
            }
        }
        // Check on each frame while the element moves, and less often while it is still.
        if (still < STABLE_FRAMES) {
            frame = requestAnimationFrame(place);
        } else {
            frame = 0;
            poll = window.setTimeout(() => {
                poll = 0;
                if (!frame) place();
            }, STILL_POLL_MS);
        }
    };
    timer = window.setTimeout(stop, durationMs + 50);
    window.addEventListener('scroll', wake, { capture: true, passive: true });
    window.addEventListener('resize', wake, { passive: true });
    running.set(el, stop);
    place();
}

// One ref callback per shimmer request. React calls a new callback with the element, so a new
// request shimmers a row again even when it is the same row.
let lastRef: { nonce: number; focus: boolean; fn: (el: Element | null) => void } | null = null;

/** A ref callback that shimmers its element when it mounts or when nonce changes. */
export function shimmerRefFor(nonce: number, opts: { focus?: boolean } = {}): (el: Element | null) => void {
    const focus = !!opts.focus;
    if (lastRef?.nonce !== nonce || lastRef.focus !== focus) {
        lastRef = {
            nonce,
            focus,
            fn: (el: Element | null) => {
                if (!el) return;
                shimmerElement(el);
                if (focus) focusUnlessTyping(el);
            },
        };
    }
    return lastRef.fn;
}

/**
 * Moves the keyboard focus to el (a screen reader then reads it), except when the user types in
 * a field, an editor or a terminal: that focus stays.
 */
export function focusUnlessTyping(el: Element): void {
    const active = typeof document === 'undefined' ? null : document.activeElement;
    if (active && active !== document.body && active.closest?.('input, textarea, select, [contenteditable="true"], .monaco-editor, .xterm')) return;
    (el as HTMLElement).focus?.({ preventScroll: true });
}

import { useLayoutEffect, useRef, type RefObject } from 'react';

type Anchor = RefObject<HTMLElement> | { x: number; y: number } | null;

interface Options {
    align?: 'left' | 'right' | 'center';
    preferAbove?: boolean;
    gap?: number;
    /** Match the button width, with room for the search input or selected value. */
    matchWidth?: number;
    maxHeight?: number;
    /** Dismiss when scrolling the surrounding pane hides the trigger. */
    onAnchorHidden?: () => void;
}

// DOMRects and hit tests use window coordinates. CSS offsets in a zoomed
// workspace are local to the popup's containing block, including in a dialog.
export function useAnchoredPopup(
    open: boolean | string | null,
    trigger: Anchor,
    popup: RefObject<HTMLElement>,
    { align = 'left', preferAbove = false, gap = 4, matchWidth, maxHeight = 480, onAnchorHidden }: Options = {},
) {
    const dismiss = useRef(onAnchorHidden);
    useLayoutEffect(() => { dismiss.current = onAnchorHidden; }, [onAnchorHidden]);
    useLayoutEffect(() => {
        const menu = popup.current;
        if (!open || !trigger || !menu) return;
        const anchor = 'current' in trigger ? trigger.current : new DOMRect(trigger.x, trigger.y, 0, 0);
        if (!anchor) return;
        const button = anchor instanceof HTMLElement ? anchor : null;
        const dialog = button?.closest('dialog[open]');
        const place = () => {
            const zoom = Number(document.body.style.zoom) || 1;
            const rect = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor;
            const frame = dialog?.getBoundingClientRect();
            const left = Math.max(0, frame?.left ?? 0) + 8;
            const top = Math.max(0, frame?.top ?? 0) + 8;
            const right = Math.min(innerWidth, frame?.right ?? innerWidth) - 8;
            const bottom = Math.min(innerHeight, frame?.bottom ?? innerHeight) - 8;
            const above = Math.min(rect.top, bottom) - top - gap;
            const below = bottom - Math.max(top, rect.bottom) - gap;

            // Measure at the fixed origin. Subtracting its coordinates also
            // handles a transformed ancestor that establishes a containing block.
            const style = menu.style;
            style.left = style.top = '0px';
            style.maxWidth = `${(right - left) / zoom}px`;
            if (matchWidth) style.width = `${Math.max(matchWidth, rect.width / zoom)}px`;
            const desired = Math.min(maxHeight, menu.scrollHeight + 2) * zoom;
            const flip = preferAbove ? above >= desired || above > below : below < desired && above > below;
            style.maxHeight = `${Math.min(maxHeight, Math.max(0, flip ? above : below) / zoom)}px`;
            const box = menu.getBoundingClientRect();
            const x = align === 'right' ? rect.right - box.width
                : align === 'center' ? rect.left + (rect.width - box.width) / 2 : rect.left;
            const y = flip ? rect.top - box.height - gap : rect.bottom + gap;
            style.left = `${(Math.max(left, Math.min(x, right - box.width)) - box.left) / zoom}px`;
            style.top = `${(Math.max(top, Math.min(y, bottom - box.height)) - box.top) / zoom}px`;
        };
        const scroll = (event: Event) => {
            const pane = event.target;
            if (pane instanceof Node && menu.contains(pane)) return;
            if (button && pane instanceof Element && pane.contains(button) && dismiss.current) {
                const clip = pane.getBoundingClientRect();
                const rect = button.getBoundingClientRect();
                if (rect.bottom <= clip.top || rect.top >= clip.bottom || rect.right <= clip.left || rect.left >= clip.right)
                    return dismiss.current();
            }
            place();
        };
        place();
        const observer = new ResizeObserver(place);
        if (button) observer.observe(button);
        observer.observe(menu);
        if (dialog) observer.observe(dialog);
        window.addEventListener('resize', place);
        window.addEventListener('zoom:changed', place);
        window.addEventListener('scroll', scroll, true);
        return () => {
            observer.disconnect();
            window.removeEventListener('resize', place);
            window.removeEventListener('zoom:changed', place);
            window.removeEventListener('scroll', scroll, true);
        };
    }, [open, trigger, popup, align, preferAbove, gap, matchWidth, maxHeight]);
}

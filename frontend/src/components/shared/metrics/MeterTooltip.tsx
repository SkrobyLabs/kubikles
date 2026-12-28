import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface Props {
    anchor: HTMLElement;
    kind: string;
    dismiss: () => void;
    children: ReactNode;
}

// The virtual table clips its cells and topology transforms the node canvas.
// Only the open tooltip needs to observe the viewport and its anchor.
export default function MeterTooltip({ anchor, kind, dismiss, children }: Props) {
    const ref = useRef<HTMLDivElement>(null);
    // A modal dialog lives above body portals and makes them inert.
    const dialog = anchor.closest('dialog[open]');
    useLayoutEffect(() => {
        const tip = ref.current!;
        const place = () => {
            const rect = anchor.getBoundingClientRect();
            const bounds = dialog?.getBoundingClientRect() ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight);
            if (!rect.width || !rect.height || rect.bottom < bounds.top || rect.top > bounds.bottom ||
                rect.right < bounds.left || rect.left > bounds.right) return dismiss();

            // Use the fixed origin in this layer. A dialog can provide its own
            // containing block, and CSS zoom scales offsets, but not DOMRects.
            const zoom = Number(document.body.style.zoom) || 1;
            const gap = 8;
            tip.style.maxWidth = `${(bounds.width - 2 * gap) / zoom}px`;
            tip.style.maxHeight = `${(bounds.height - 2 * gap) / zoom}px`;
            tip.style.left = tip.style.top = '0';
            const box = tip.getBoundingClientRect();
            const left = rect.left + (rect.width - box.width) / 2;
            const top = rect.top - bounds.top >= box.height + 2 * gap ? rect.top - gap - box.height : rect.bottom + gap;
            const x = Math.max(bounds.left + gap, Math.min(left, bounds.right - box.width - gap));
            const y = Math.max(bounds.top + gap, Math.min(top, bounds.bottom - box.height - gap));
            tip.style.left = `${(x - box.left) / zoom}px`;
            tip.style.top = `${(y - box.top) / zoom}px`;
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            dismiss();
        };
        const scroll = (event: Event) => {
            if (event.target instanceof Node && tip.contains(event.target)) return;
            if (document.activeElement === anchor) place();
            else dismiss();
        };
        // A hovered meter supersedes a keyboard tooltip without moving focus.
        window.dispatchEvent(new Event('resource-meter:open'));
        window.addEventListener('resource-meter:open', dismiss);
        place();
        const observer = new ResizeObserver(place);
        observer.observe(anchor);
        observer.observe(tip);
        window.addEventListener('resize', place);
        window.addEventListener('zoom:changed', place);
        window.addEventListener('scroll', scroll, true);
        window.addEventListener('keydown', escape, true);
        return () => {
            observer.disconnect();
            window.removeEventListener('resource-meter:open', dismiss);
            window.removeEventListener('resize', place);
            window.removeEventListener('zoom:changed', place);
            window.removeEventListener('scroll', scroll, true);
            window.removeEventListener('keydown', escape, true);
        };
    }, [anchor, dialog, dismiss]);

    return createPortal(
        <div ref={ref} role="tooltip" className="resource-meter-tooltip" data-kind={kind}>
            {children}
        </div>, dialog ?? document.body,
    );
}

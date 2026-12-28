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
    useLayoutEffect(() => {
        const tip = ref.current!;
        const place = () => {
            const rect = anchor.getBoundingClientRect();
            if (!rect.width || !rect.height || rect.bottom < 0 || rect.top > window.innerHeight) return dismiss();
            // The desktop app sets CSS zoom on body. Viewport rectangles are
            // already scaled, while fixed offsets inside the portal are not.
            const zoom = Number(document.body.style.zoom) || 1;
            const gap = 8;
            tip.style.maxWidth = `${(window.innerWidth - 2 * gap) / zoom}px`;
            tip.style.maxHeight = `${(window.innerHeight - 2 * gap) / zoom}px`;
            const box = tip.getBoundingClientRect();
            const left = rect.left + (rect.width - box.width) / 2;
            const top = rect.top >= box.height + 2 * gap ? rect.top - gap - box.height : rect.bottom + gap;
            tip.style.left = `${Math.max(gap, Math.min(left, window.innerWidth - box.width - gap)) / zoom}px`;
            tip.style.top = `${Math.max(gap, Math.min(top, window.innerHeight - box.height - gap)) / zoom}px`;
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
            window.removeEventListener('resize', place);
            window.removeEventListener('zoom:changed', place);
            window.removeEventListener('scroll', scroll, true);
            window.removeEventListener('keydown', escape, true);
        };
    }, [anchor, dismiss]);

    return createPortal(
        <div ref={ref} role="tooltip" className="resource-meter-tooltip" data-kind={kind}>
            {children}
        </div>, document.body,
    );
}

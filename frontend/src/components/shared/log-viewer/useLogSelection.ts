import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { orderedRange, selectionText, type Position, type SelectionRange, type SelectionRows } from './logSelection';
import type { LogView } from './useLogDisplay';

function position(region: HTMLElement, node: Node | null, offset: number): Position | null {
    if (!node || !region.contains(node)) return null;
    const el = node instanceof Element ? node : node.parentElement;
    const span = el?.closest('[data-log-content]');
    const line = span?.closest<HTMLElement>('[data-log-idx]');
    if (!span || !line) return null;
    const range = document.createRange();
    range.setStart(span, 0);
    range.setEnd(node, offset);
    return {
        id: Number(line.dataset.logIdx),
        cell: Array.from(line.querySelectorAll('[data-log-content]')).indexOf(span),
        offset: range.toString().length,
    };
}

function rangeForChars(root: HTMLElement, from: number, to: number) {
    const range = document.createRange();
    let counted = 0;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
        const next = counted + (node.textContent?.length ?? 0);
        if (from >= counted && from < next) range.setStart(node, from - counted);
        if (to <= next) {
            range.setEnd(node, to - counted);
            return range;
        }
        counted = next;
    }
    return null;
}

function paint(region: HTMLElement, [start, end]: SelectionRange) {
    region.querySelectorAll<HTMLElement>('[data-log-idx]').forEach(line => {
        const id = Number(line.dataset.logIdx);
        if (id < start.id || id > end.id) return;
        const lineRect = line.getBoundingClientRect();
        line.querySelectorAll<HTMLElement>('[data-log-content]').forEach((span, cell) => {
            if ((id === start.id && cell < start.cell) || (id === end.id && cell > end.cell)) return;
            const length = span.textContent?.length ?? 0;
            const from = id === start.id && cell === start.cell ? start.offset : 0;
            const to = id === end.id && cell === end.cell ? Math.min(length, end.offset) : length;
            if (to <= from) return;
            const range = rangeForChars(span, from, to);
            if (!range) return;
            // Clamp the highlight to the visible cell when text has been ellipsized.
            const box = span.getBoundingClientRect();
            for (const rect of Array.from(range.getClientRects())) {
                const left = Math.max(rect.left, box.left);
                const top = Math.max(rect.top, box.top);
                const width = Math.min(rect.right, box.right) - left;
                const height = Math.min(rect.bottom, box.bottom) - top;
                if (width <= 0 || height <= 0) continue;
                const overlay = document.createElement('div');
                overlay.className = 'log-selection-overlay';
                overlay.style.left = (left - lineRect.left) + 'px';
                overlay.style.top = (top - lineRect.top) + 'px';
                overlay.style.width = width + 'px';
                overlay.style.height = height + 'px';
                line.appendChild(overlay);
            }
        });
    });
}

/** Virtuoso recycles nodes, so freeze the buffer selection on mouseup. Paint it on newly
 * mounted cells, and reconstruct copied text from the same cell values as the renderer. */
export function useLogSelection(ref: RefObject<HTMLDivElement>, view: LogView, rows: SelectionRows, revision: unknown) {
    const current = useRef(rows);
    useLayoutEffect(() => { current.current = rows; }, [rows]);
    const selected = useRef<SelectionRange | null>(null);
    const hasOverlays = useRef(false);
    const repaint = useCallback(() => {
        const region = ref.current;
        if (!region || (!selected.current && !hasOverlays.current)) return;
        region.querySelectorAll('.log-selection-overlay').forEach(el => el.remove());
        hasOverlays.current = !!selected.current;
        if (selected.current) paint(region, selected.current);
    }, [ref]);

    useLayoutEffect(() => {
        selected.current = null;
        repaint();
    }, [view, revision, repaint]);

    useEffect(() => {
        const region = ref.current;
        if (!region) return;
        let frame = 0;
        const schedule = () => {
            if (frame || !selected.current) return;
            frame = requestAnimationFrame(() => { frame = 0; repaint(); });
        };
        const observer = new MutationObserver(mutations => {
            if (!selected.current) return;
            // Ignore our own overlay mutations to avoid a feedback loop.
            if (mutations.some(m => m.type === 'attributes' || [...Array.from(m.addedNodes), ...Array.from(m.removedNodes)]
                .some(n => !(n instanceof Element && n.classList.contains('log-selection-overlay'))))) schedule();
        });
        observer.observe(region, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-log-idx'] });
        const resize = new ResizeObserver(schedule);
        resize.observe(region);

        let held = false;
        let anchor: Position | null = null;
        const onSelection = () => {
            const sel = document.getSelection();
            if (!sel?.rangeCount) return;
            if (sel.anchorNode === region && sel.focusNode === region && !sel.isCollapsed) {
                // The app scopes Cmd+A to the active region. Include unmounted rows too.
                const { getRow, displayCount } = current.current;
                const first = getRow(0)?.originalIndex;
                const last = getRow(displayCount - 1)?.originalIndex;
                if (first === undefined || last === undefined) return;
                selected.current = [
                    { id: first, cell: 0, offset: 0 },
                    { id: last, cell: view.mode === 'raw' ? 0 : view.columns.length - 1, offset: Number.MAX_SAFE_INTEGER },
                ];
            } else {
                if (!held && selected.current) return;
                anchor = position(region, sel.anchorNode, sel.anchorOffset) ?? anchor;
                const focus = position(region, sel.focusNode, sel.focusOffset);
                if (!anchor || !focus) return;
                selected.current = orderedRange(anchor, focus);
            }
            repaint();
        };
        const down = (event: MouseEvent) => {
            held = region.contains(event.target as Node);
            if (!event.shiftKey) {
                anchor = null;
                selected.current = null;
                repaint();
            }
        };
        const up = () => { held = false; };
        const copy = (event: ClipboardEvent) => {
            const sel = document.getSelection();
            if (!selected.current || !sel || (!region.contains(sel.anchorNode) && !region.contains(sel.focusNode))) return;
            event.clipboardData?.setData('text/plain', selectionText(view, current.current, selected.current));
            event.preventDefault();
        };
        document.addEventListener('selectionchange', onSelection);
        document.addEventListener('mousedown', down);
        document.addEventListener('mouseup', up);
        document.addEventListener('copy', copy);
        return () => {
            observer.disconnect();
            resize.disconnect();
            cancelAnimationFrame(frame);
            document.removeEventListener('selectionchange', onSelection);
            document.removeEventListener('mousedown', down);
            document.removeEventListener('mouseup', up);
            document.removeEventListener('copy', copy);
        };
    }, [ref, view, repaint, revision]);
    return repaint;
}

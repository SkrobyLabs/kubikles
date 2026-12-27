import React, { useLayoutEffect, useRef, useState } from 'react';
import type { VirtuosoHandle } from 'react-virtuoso';
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { horizontalListSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { columnWidth, fieldLabel, maxWidth, minWidth, type LogColumn } from './logLayout';
import type { LogDisplay } from './useLogDisplay';
import './structuredLogs.css';

interface Preview { key: string; width: number }

function ColumnHeader({ column, afterMessage, display, preview }: {
    column: LogColumn;
    afterMessage: boolean;
    display: LogDisplay;
    preview: (draft: Preview | null) => void;
}) {
    const { key } = column;
    const label = fieldLabel(key);
    const width = columnWidth(column);
    const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: key });
    const drag = useRef<{ start: number; width: number } | null>(null);
    const clamp = (size: number) => Math.round(Math.max(minWidth(key), Math.min(maxWidth, size)));
    const direction = afterMessage ? -1 : 1;
    const sizeAt = (x: number) => clamp(drag.current!.width + direction * (x - drag.current!.start));

    return (
        <div ref={setNodeRef} className="log-heading"
            style={{ transform: CSS.Translate.toString(transform), transition, zIndex: isDragging ? 1 : undefined }}>
            <button type="button" {...attributes} {...listeners} title={`Drag to move ${label}`}
                aria-label={`Move ${label}`} className="truncate text-left w-full cursor-grab">
                {label}
            </button>
            {key !== '@message' && (
                <span role="separator" tabIndex={0} aria-orientation="vertical" aria-label={`Resize ${label}`}
                    aria-valuenow={width} aria-valuemin={minWidth(key)} aria-valuemax={maxWidth}
                    title={`Resize ${label} · double-click to reset`}
                    className={`log-resize ${afterMessage ? 'left-0' : 'right-0'}`}
                    onDoubleClick={() => display.resize(key)}
                    onKeyDown={e => {
                        if (e.key === 'Home') display.resize(key);
                        else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                            display.resize(key, clamp(width + (e.key === 'ArrowLeft' ? -16 : 16) * direction));
                        } else return;
                        e.preventDefault();
                        e.stopPropagation();
                    }}
                    onPointerDown={e => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        e.currentTarget.setPointerCapture(e.pointerId);
                        drag.current = { start: e.clientX, width };
                    }}
                    onPointerMove={e => {
                        if (drag.current) preview({ key, width: sizeAt(e.clientX) });
                    }}
                    onPointerUp={e => {
                        if (drag.current) display.resize(key, sizeAt(e.clientX));
                    }}
                    onLostPointerCapture={() => {
                        drag.current = null;
                        preview(null);
                    }} />
            )}
        </div>
    );
}

const ColumnHeaders = React.memo(function ColumnHeaders({ display, preview }: {
    display: LogDisplay; preview: (draft: Preview | null) => void;
}) {
    const { columns } = display.view;
    const message = columns.findIndex(c => c.key === '@message');
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    );
    return (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => {
            if (over && over.id !== active.id) display.move(String(active.id), String(over.id));
        }}>
            <SortableContext items={columns.map(c => c.key)} strategy={horizontalListSortingStrategy}>
                <div className="log-grid">
                    <span />
                    {columns.map((column, i) => (
                        <ColumnHeader key={column.key} column={column} afterMessage={i > message}
                            display={display} preview={preview} />
                    ))}
                </div>
            </SortableContext>
        </DndContext>
    );
});

interface GridProps {
    display: LogDisplay;
    list: React.RefObject<VirtuosoHandle>;
    pinned?: boolean;
    children: React.ReactNode;
}

interface Anchor { index: number; offset: number }

// getSnapshotBeforeUpdate runs before React changes the row heights. Capture a visible
// entry then so Virtuoso can anchor it while it measures the new layout.
class LogTrack extends React.Component<GridProps, object, Anchor | null> {
    private track = React.createRef<HTMLDivElement>();

    getSnapshotBeforeUpdate(prev: GridProps): Anchor | null {
        const { display, pinned } = this.props;
        if (pinned || prev.display.layout === display.layout || prev.display.view.read !== display.view.read) return null;
        const scroller = this.track.current?.querySelector<HTMLElement>('[data-virtuoso-scroller]');
        if (!scroller?.scrollTop) return null;
        const viewport = scroller.getBoundingClientRect();
        for (const element of scroller.querySelectorAll<HTMLElement>('[data-index]')) {
            const row = element.getBoundingClientRect();
            if (row.top >= viewport.top && row.top < viewport.bottom) {
                return { index: Number(element.dataset.index), offset: viewport.top - row.top };
            }
        }
        return null;
    }

    componentDidUpdate(_prev: GridProps, _state: object, anchor: Anchor | null) {
        if (anchor) this.props.list.current?.scrollToIndex({ ...anchor, align: 'start', behavior: 'auto' });
    }

    render() {
        return <div ref={this.track} className="log-track">{this.props.children}</div>;
    }
}

/** Header and virtual list share one horizontal scrollbar. Only Virtuoso scrolls vertically.
 * Keep the same children mounted while changing layout to preserve history and scroll state. */
export function LogGrid({ display, list, pinned, children }: GridProps) {
    const { columns, mode } = display.view;
    const grid = mode === 'columns';
    const [preview, setPreview] = useState<Preview | null>(null);
    const header = useRef<HTMLDivElement>(null);
    const outer = useRef<HTMLDivElement>(null);
    // Opening Details shortens the viewport. Keep the chosen line visible without
    // scrolling a parent panel or disturbing the horizontal position.
    useLayoutEffect(() => {
        if (!display.selected) return;
        const scroller = outer.current?.querySelector<HTMLElement>('[data-virtuoso-scroller]');
        const row = scroller?.querySelector(`[data-log-idx="${display.selected.id}"]`);
        if (!row || !scroller) return;
        const box = row.getBoundingClientRect();
        const viewport = scroller.getBoundingClientRect();
        if (box.bottom > viewport.bottom) scroller.scrollTop += Math.min(box.top - viewport.top, box.bottom - viewport.bottom);
    }, [display.selected]);

    useLayoutEffect(() => {
        if (!grid || !header.current) return;
        const el = header.current;
        const measure = () => outer.current?.style.setProperty('--log-scrollbar', `${el.offsetWidth - el.clientWidth}px`);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [grid]);

    const message = columns.findIndex(c => c.key === '@message');
    const widths = columns.map(c => preview?.key === c.key ? preview.width : columnWidth(c));
    const tracks = widths.map((w, i) => i === message ? `minmax(${w}px, 1fr)` : `${w}px`);
    const style = grid ? {
        '--log-tracks': `22px ${tracks.join(' ')}`,
        '--log-min': `${widths.reduce((a, b) => a + b, 22)}px`,
    } as React.CSSProperties : undefined;

    return (
        <div ref={outer} className="log-layout" style={style} data-log-mode={mode}>
            <LogTrack display={display} list={list} pinned={pinned}>
                {grid && (
                    <div ref={header} className="log-head">
                        <ColumnHeaders display={display} preview={setPreview} />
                    </div>
                )}
                {children}
            </LogTrack>
        </div>
    );
}

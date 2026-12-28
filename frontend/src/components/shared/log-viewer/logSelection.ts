import { rowCells } from './logCells';
import type { LogView } from './useLogDisplay';
import type { DisplayRow } from './useLogSearch';

export interface Position { id: number; cell: number; offset: number }
export type SelectionRange = [Position, Position];
export interface SelectionRows {
    displayCount: number;
    getRow: (index: number) => DisplayRow | null;
}

export function orderedRange(anchor: Position, focus: Position): SelectionRange | null {
    const order = anchor.id - focus.id || anchor.cell - focus.cell || anchor.offset - focus.offset;
    return order === 0 ? null : order < 0 ? [anchor, focus] : [focus, anchor];
}

/** Use stable ids, never recycled DOM positions. Only include entries in the current
 * filtered view, even when Virtuoso has unmounted everything between the endpoints. */
export function selectionText(view: LogView, rows: SelectionRows, [start, end]: SelectionRange) {
    const parts: string[] = [];
    for (let i = 0; i < rows.displayCount; i++) {
        const row = rows.getRow(i);
        const id = row?.originalIndex;
        if (id === undefined || !row?.entry || id < start.id) continue;
        if (id > end.id) break;
        const cells = rowCells(view, row.entry);
        const first = id === start.id ? start.cell : 0;
        const last = id === end.id ? end.cell : cells.length - 1;
        if (id === end.id) cells[last] = cells[last].slice(0, end.offset);
        if (id === start.id) cells[first] = cells[first].slice(start.offset);
        parts.push(cells.slice(first, last + 1).join('\t'));
    }
    return parts.join('\n');
}

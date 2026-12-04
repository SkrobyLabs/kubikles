// Click-time confirmation for bulk actions on a windowed list: the selected rows are checked
// against the view's current filtered list, rows that left it are pruned from the selection, and
// only the rest is returned. Whenever nothing can run the user is told why, so a click is never
// left without an answer. The result is null when the caller must do nothing (already reported).

interface RefItem {
    metadata: { uid: string; name?: string; namespace?: string };
}

interface ConfirmingView {
    confirmSelection: (uids: string[]) => Promise<string[]>;
}

interface PrunableSelection {
    pruneByUids?: (uids: string[]) => void;
    deselectAll?: () => void;
}

export interface BulkNotice {
    type: 'info' | 'warning' | 'error';
    title: string;
    message: string;
}

export type BulkNotify = (notice: BulkNotice) => void;

export async function confirmedRefs<T extends RefItem>(
    view: ConfirmingView,
    selection: PrunableSelection,
    refs: T[],
    notify: BulkNotify,
    /** False once the list the click came from is gone (another view, unmounted). */
    isCurrent: () => boolean = () => true,
): Promise<T[] | null> {
    if (refs.length === 0) return null;
    let stale: string[];
    try {
        stale = await view.confirmSelection(refs.map(r => r.metadata.uid));
    } catch (e) {
        notify({
            type: 'error',
            title: 'Could not verify the selection; nothing was done',
            message: String((e as Error)?.message ?? e),
        });
        return null;
    }
    if (!isCurrent()) {
        notify({ type: 'warning', title: 'The list changed while the selection was checked', message: 'Nothing was done. Select the items again.' });
        return null;
    }
    if (stale.length === 0) return refs;
    selection.pruneByUids?.(stale);
    const gone = new Set(stale);
    const kept = refs.filter(r => !gone.has(r.metadata.uid));
    if (kept.length === 0) {
        selection.deselectAll?.();
        notify({ type: 'warning', title: 'The selected items are no longer in the list', message: 'Nothing was done and the selection was cleared.' });
        return null;
    }
    notify({
        type: 'info',
        title: `${stale.length} of ${refs.length} selected items are no longer in the list`,
        message: `They were skipped; the action continues with the other ${kept.length}.`,
    });
    return kept;
}

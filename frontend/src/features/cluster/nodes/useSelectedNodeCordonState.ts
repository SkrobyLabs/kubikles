import { useEffect, useMemo, useRef, useState } from 'react';
import type { ViewHandle, ViewSnapshot } from '~/lib/views/viewClient';
import type { RefItem } from '~/hooks/useSelection';
import { cordonStateOfSelection, fetchCordonedStates, type CordonState } from './bulkCordon';

const FETCH_DEBOUNCE_MS = 250;
const NO_ROWS: any[] = [];

/**
 * Cordon and uncordon button visibility for the selection of a windowed node list, as the legacy
 * list decides it from its selected items. Selected rows in the loaded window answer from their
 * pinned `unschedulable` cell, synchronously, so a click shows the right buttons at once and a
 * change of the node follows. Only selected rows outside the window are fetched as objects, after a
 * debounce and only for uids not fetched before; a version bump of the view refetches nothing. Their
 * answer is kept until the selection is cleared, so a node cordoned elsewhere while it is off screen
 * shows its old state until it scrolls into the window. While some are unknown the buttons follow
 * the known rows; both show only when nothing is known.
 */
export function useSelectedNodeCordonState(
    view: ViewHandle | null,
    snapshot: ViewSnapshot | null,
    selectedRefs: RefItem[],
    enabled: boolean,
): CordonState {
    const epoch = snapshot?.epoch ?? 0;
    const [fetched, setFetched] = useState<ReadonlyMap<string, boolean>>(() => new Map());
    const asked = useRef(new Set<string>());

    const loaded = useMemo(
        () => (view && enabled && selectedRefs.length > 0 ? view.loadedRows() : NO_ROWS),
        // loadedRows is read when rows or their order changed (the epoch) or the selection did.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [view, enabled, epoch, selectedRefs]);
    const selectedUids = useMemo(() => selectedRefs.map(r => r.metadata.uid), [selectedRefs]);
    const { state, missing } = useMemo(
        () => cordonStateOfSelection(selectedUids, loaded, fetched),
        [selectedUids, loaded, fetched]);

    // Only the identity of the missing uids matters: a new array with the same uids does not refetch.
    const missingKey = missing.filter(uid => !asked.current.has(uid)).join('\n');
    useEffect(() => {
        if (selectedRefs.length === 0) {
            asked.current.clear();
            setFetched(prev => (prev.size === 0 ? prev : new Map()));
        }
    }, [selectedRefs.length]);
    useEffect(() => {
        if (!view || !enabled || missingKey === '') return;
        const want = new Set(missingKey.split('\n'));
        const refs = selectedRefs.filter(r => want.has(r.metadata.uid));
        let cancelled = false;
        const timer = setTimeout(() => {
            for (const r of refs) asked.current.add(r.metadata.uid);
            void fetchCordonedStates(view, refs).then(states => {
                if (cancelled || states.size === 0) return;
                setFetched(prev => new Map([...prev, ...states]));
            });
        }, FETCH_DEBOUNCE_MS);
        return () => { cancelled = true; clearTimeout(timer); };
        // The refs are looked up by the missing uids; the key is what changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [view, enabled, missingKey]);

    return state;
}

export type CordonAction = 'cordon' | 'uncordon';

/**
 * Whether a bulk cordon or uncordon has anything to act on. The legacy list hides the button when
 * no selected node qualifies; a windowed list cannot know that before the objects are fetched, so
 * it checks here and the modal then lists every selected node, as the legacy one does.
 */
export function hasCordonTargets(nodes: any[], action: CordonAction): boolean {
    return nodes.some((n: any) => (action === 'cordon' ? !n.spec?.unschedulable : n.spec?.unschedulable === true));
}

export interface CordonState {
    /** At least one selected node can be cordoned. */
    hasSchedulable: boolean;
    /** At least one selected node can be uncordoned. */
    hasCordoned: boolean;
}

/** Which bulk buttons apply to a set of nodes, as the legacy list decides from its selected items. */
export function cordonStateOf(nodes: any[]): CordonState {
    return { hasSchedulable: hasCordonTargets(nodes, 'cordon'), hasCordoned: hasCordonTargets(nodes, 'uncordon') };
}

/** Both buttons, shown only when nothing is known about the selection yet. */
export const UNKNOWN_CORDON_STATE: CordonState = { hasSchedulable: true, hasCordoned: true };

/** Beyond this many selected nodes outside the window the objects are not fetched to decide button visibility. */
export const MAX_SELECTED_FOR_STATE = 5000;

/** The pinned `unschedulable` cell of a windowed node row: "true" for a cordoned node, "" otherwise. */
export const isCordonedRow = (row: any): boolean => row?.cells?.unschedulable === 'true';

export interface SelectionCordonState {
    state: CordonState;
    /** Selected uids whose schedulable state is not known (not in the loaded rows, not fetched yet). */
    missing: string[];
}

/**
 * The button state of a selection in a windowed list, from what is known without a request: the
 * pinned `unschedulable` cell of selected rows that are in the loaded window (synchronous, and it
 * follows the node as it changes), then `fetched` (the state of selected nodes outside the window,
 * read from their objects). Buttons follow the known rows; both show only when nothing is known.
 */
export function cordonStateOfSelection(selected: Iterable<string>, loadedRows: any[], fetched: ReadonlyMap<string, boolean>): SelectionCordonState {
    const byUid = new Map<string, any>();
    for (const row of loadedRows) if (row?.metadata?.uid) byUid.set(row.metadata.uid, row);
    let hasSchedulable = false;
    let hasCordoned = false;
    let any = false;
    const missing: string[] = [];
    for (const uid of selected) {
        const row = byUid.get(uid);
        let cordoned: boolean | undefined;
        if (row) cordoned = isCordonedRow(row);
        else cordoned = fetched.get(uid);
        if (cordoned === undefined) {
            missing.push(uid);
            continue;
        }
        any = true;
        if (cordoned) hasCordoned = true;
        else hasSchedulable = true;
    }
    if (!any && missing.length > 0) return { state: UNKNOWN_CORDON_STATE, missing };
    return { state: { hasSchedulable, hasCordoned }, missing };
}

/**
 * Reads the cordoned state of selected nodes that are outside the window, through the view (the
 * object route over the shared shard). A failed fetch yields nothing for them.
 */
export async function fetchCordonedStates(view: { getObjects(refs: any[]): Promise<any[]> }, refs: any[]): Promise<Map<string, boolean>> {
    const out = new Map<string, boolean>();
    if (refs.length === 0 || refs.length > MAX_SELECTED_FOR_STATE) return out;
    try {
        const objects = await view.getObjects(refs);
        for (const o of objects) if (o?.metadata?.uid) out.set(o.metadata.uid, o.spec?.unschedulable === true);
    } catch {
        // Leave them unknown.
    }
    return out;
}

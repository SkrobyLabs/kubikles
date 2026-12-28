import { createContext } from 'react';

/**
 * The view and context of the main pane. The resource list of the main view reads it to take
 * Kubikles link requests; lists in bottom tabs and dialogs see null and take none.
 */
export interface FrozenList {
    at: number;
    count: number;
    rows: { name: string; namespace: string; uid: string; status: string }[];
}

export interface MainListInfo {
    remember?: (snapshot: FrozenList) => void;
    view: string;
    context: string;
}

export const MainListContext = createContext<MainListInfo | null>(null);

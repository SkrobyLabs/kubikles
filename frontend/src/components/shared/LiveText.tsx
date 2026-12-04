import React, { useEffect, useReducer } from 'react';

export interface LiveValue {
    text: React.ReactNode;
    /** Milliseconds until `text` changes; null when it never will (a finished job, a suspended cron job). */
    nextChangeMs: number | null;
}

/**
 * A text that follows the wall clock between two updates from the cluster, like LiveAge does for
 * ages. `compute` reads the clock (Date.now) and returns the current text and the time until it
 * next changes; the component re-renders itself exactly then. `inputsKey` identifies the inputs
 * `compute` closes over: while it is unchanged the parent's re-renders do not touch this cell.
 * Timers of a hidden window are throttled by the browser, so no extra care is taken for it.
 */
export const LiveText = React.memo(function LiveText({ compute }: { compute: () => LiveValue; inputsKey: string }) {
    const [, tick] = useReducer((n: number) => n + 1, 0);
    const { text, nextChangeMs } = compute();
    useEffect(() => {
        if (nextChangeMs === null) return;
        const id = setTimeout(tick, Math.max(nextChangeMs, 16));
        return () => clearTimeout(id);
    });
    return <>{text}</>;
}, (prev, next) => prev.inputsKey === next.inputsKey);

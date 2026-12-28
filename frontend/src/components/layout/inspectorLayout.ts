export type Dock = 'auto' | 'side' | 'below';
export type InspectionMode = 'inspect' | 'list' | 'full';

export interface InspectorPreferences {
    dock: Dock;
    side: number;
    below: number;
}

export const defaultInspector: InspectorPreferences = { dock: 'auto', side: 42, below: 48 };
export const inspectorKey = 'kubikles.inspector.v1';

export function readInspector(): InspectorPreferences {
    try {
        const saved = JSON.parse(localStorage.getItem(inspectorKey) || '{}');
        const sane = (n: unknown) => typeof n === 'number' && n > 0 && n < 100;
        return {
            dock: saved.dock === 'side' || saved.dock === 'below' ? saved.dock : 'auto',
            side: sane(saved.side) ? saved.side : defaultInspector.side,
            below: sane(saved.below) ? saved.below : defaultInspector.below,
        };
    } catch {
        return defaultInspector;
    }
}

// Sizes refer to the usable content area, after navigation, context tabs,
// the plugin panel and UI zoom. Never squeeze two panes into a phone viewport.
export function inspectorLayout(width: number, height: number, pref: InspectorPreferences, mode: InspectionMode) {
    const canSide = width >= 1024 && height >= 380;
    const canBelow = width >= 640 && height >= 652;
    // A technically possible lower dock can leave only four or five rows
    // after both toolbars. Reserve roughly seven rows and a useful overview
    // by default. A deliberate lower dock can still favor wide log lines.
    const lower = canBelow && (pref.dock === 'below' || height >= 820);
    const dock = canSide && (pref.dock !== 'below' || !canBelow) ? 'side' : lower ? 'below' : 'full';
    const layout = mode === 'inspect' ? dock : mode;
    const side = dock === 'side';
    const total = Math.max(1, (side ? width : height) - 6);
    const min = Math.min(side ? 416 : 318, total);
    const max = Math.max(min, total - (side ? 536 : 288));
    const size = Math.round(Math.min(max, Math.max(min, total * (side ? pref.side : pref.below) / 100)));
    return { layout, dock, canSide, canBelow, side, min, max, total, size };
}

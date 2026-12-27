import type { ColumnFilter } from './resourceListPipeline';

// These are regular column filters in both pipelines, so they also survive a
// saved view and cover matches outside the virtualized window. Keep the wording
// specific to what the selected field can actually establish.
interface Shortcut { key: string; pattern: string; label: string; description: string }
const shortcuts: Record<string, Shortcut> = {
    pods: { key: 'status', pattern: 'Pending|Failed|Unknown|Error|BackOff|ErrImage|Invalid|Evicted|OOMKilled|NotReady|CreateContainer|RunContainer|Blocked',
        label: 'Needs attention', description: 'Show waiting, failed, unknown and unhealthy pod statuses' },
    nodes: { key: 'conditions', pattern: 'NotReady|Pressure|Unavailable|SchedulingDisabled',
        label: 'Needs attention', description: 'Not ready, under pressure, network unavailable or scheduling disabled' },
    namespaces: { key: 'status', pattern: '^Terminating$', label: 'Terminating', description: 'Show namespaces awaiting deletion' },
    events: { key: 'type', pattern: '^Warning$', label: 'Warnings', description: 'Show Warning events' },
    jobs: { key: 'condition', pattern: 'Fail|Deadline', label: 'Failed', description: 'Show failed and overdue jobs' },
    pvs: { key: 'status', pattern: 'Failed|Released', label: 'Needs attention', description: 'Show released and failed volumes' },
    pvcs: { key: 'status', pattern: 'Pending|Lost', label: 'Needs attention', description: 'Show pending and lost claims' },
};

export function listShortcut(type: string | null, columns: { key: string }[]): Shortcut | undefined {
    const shortcut = type && Object.prototype.hasOwnProperty.call(shortcuts, type) ? shortcuts[type] : undefined;
    return shortcut && columns.some(c => c.key === shortcut.key) ? shortcut : undefined;
}

export function isShortcutFilter(shortcut: Shortcut | undefined, key: string, filter?: ColumnFilter) {
    return !!shortcut && shortcut.key === key && filter?.type === 'regex' && !filter.conditions && filter.pattern === shortcut.pattern;
}

// Preserve an explicit saved order. Otherwise put object health next to identity
// so a side inspector does not push failed pods or nodes off the screen.
export function defaultListOrder<T extends { key: string }>(columns: T[]): T[] {
    const fixed = ['name', 'namespace', 'status', 'conditions', 'ready', 'condition'];
    const priority = (key: string) => fixed.includes(key) ? fixed.indexOf(key) : fixed.length;
    if (!columns.some(c => c.key === 'name')) return columns;
    return [...columns].sort((a, b) => priority(a.key) - priority(b.key));
}

import { helmMenu } from '../plugins/helm/menu';
import { DEFAULT_MENU_SECTIONS } from './menuSections';
import {
    CubeIcon,
    ServerIcon,
    GlobeAltIcon,
    DocumentTextIcon,
    LockClosedIcon,
    RocketLaunchIcon,
    ServerStackIcon,
    Square2StackIcon,
    CircleStackIcon,
    CommandLineIcon,
    CpuChipIcon,
    ClockIcon,
    FolderIcon,
    BellAlertIcon,
    PuzzlePieceIcon,
    ArrowsRightLeftIcon,
    TagIcon,
    Cog6ToothIcon,
    SignalIcon,
    UserIcon,
    KeyIcon,
    LinkIcon,
    ShieldCheckIcon,
    ArrowsPointingOutIcon,
    ShieldExclamationIcon,
    ChartBarIcon,
    AdjustmentsHorizontalIcon,
    QueueListIcon,
    FingerPrintIcon,
    BoltIcon,
    BugAntIcon,
    PencilSquareIcon,
} from '@heroicons/react/24/outline';

// ---- Types ----

export interface MenuItemDef {
    id: string;
    label: string;
    icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
    defaultSection: string;
    plugin?: string;
    /** If true, new items are excluded (hidden) by default instead of auto-injected */
    defaultHidden?: boolean;
}


export interface SidebarLayoutSection {
    id: string;
    title: string;
    items: string[];
    isCustom?: boolean;
    itemLabels?: Record<string, string>;
}

/** Section IDs that cannot be deleted by the user */
export const FIXED_SECTION_IDS = new Set(['custom-resources']);

// ---- Default menu sections (matches original Sidebar.tsx order) ----

export { DEFAULT_MENU_SECTIONS } from './menuSections';
export type { MenuSectionDef } from './menuSections';

// ---- All menu items (flat map for lookups) ----

export const ALL_MENU_ITEMS: Record<string, MenuItemDef> = {
    'metrics-overview':      { id: 'metrics-overview',      label: 'Overview',               icon: ChartBarIcon,              defaultSection: 'metrics' },
    'metrics-settings':      { id: 'metrics-settings',      label: 'Settings',               icon: Cog6ToothIcon,             defaultSection: 'metrics' },
    'nodes':                 { id: 'nodes',                 label: 'Nodes',                  icon: ServerIcon,                defaultSection: 'cluster' },
    'namespaces':            { id: 'namespaces',            label: 'Namespaces',             icon: FolderIcon,                defaultSection: 'cluster' },
    'events':                { id: 'events',                label: 'Events',                 icon: BellAlertIcon,             defaultSection: 'cluster' },
    'priorityclasses':       { id: 'priorityclasses',       label: 'Priority Classes',       icon: BoltIcon,                  defaultSection: 'cluster' },
    'pods':                  { id: 'pods',                  label: 'Pods',                   icon: CubeIcon,                  defaultSection: 'workloads' },
    'deployments':           { id: 'deployments',           label: 'Deployments',            icon: RocketLaunchIcon,          defaultSection: 'workloads' },
    'statefulsets':          { id: 'statefulsets',           label: 'StatefulSets',           icon: CircleStackIcon,           defaultSection: 'workloads' },
    'daemonsets':            { id: 'daemonsets',             label: 'DaemonSets',             icon: CpuChipIcon,               defaultSection: 'workloads' },
    'replicasets':           { id: 'replicasets',            label: 'ReplicaSets',            icon: Square2StackIcon,          defaultSection: 'workloads' },
    'jobs':                  { id: 'jobs',                  label: 'Jobs',                   icon: CommandLineIcon,           defaultSection: 'workloads' },
    'cronjobs':              { id: 'cronjobs',              label: 'CronJobs',               icon: ClockIcon,                 defaultSection: 'workloads' },
    'configmaps':            { id: 'configmaps',            label: 'ConfigMaps',             icon: DocumentTextIcon,          defaultSection: 'config' },
    'secrets':               { id: 'secrets',               label: 'Secrets',                icon: LockClosedIcon,            defaultSection: 'config' },
    'hpas':                  { id: 'hpas',                  label: 'HPAs',                   icon: ChartBarIcon,              defaultSection: 'config' },
    'pdbs':                  { id: 'pdbs',                  label: 'PDBs',                   icon: ShieldExclamationIcon,     defaultSection: 'config' },
    'resourcequotas':        { id: 'resourcequotas',        label: 'Resource Quotas',        icon: AdjustmentsHorizontalIcon, defaultSection: 'config' },
    'limitranges':           { id: 'limitranges',           label: 'Limit Ranges',           icon: ArrowsPointingOutIcon,     defaultSection: 'config' },
    'leases':                { id: 'leases',                label: 'Leases',                 icon: ClockIcon,                 defaultSection: 'config' },
    'services':              { id: 'services',              label: 'Services',               icon: GlobeAltIcon,              defaultSection: 'network' },
    'endpoints':             { id: 'endpoints',             label: 'Endpoints',              icon: QueueListIcon,             defaultSection: 'network' },
    'endpointslices':        { id: 'endpointslices',        label: 'Endpoint Slices',        icon: QueueListIcon,             defaultSection: 'network' },
    'ingresses':             { id: 'ingresses',             label: 'Ingresses',              icon: ArrowsRightLeftIcon,       defaultSection: 'network' },
    'ingressclasses':        { id: 'ingressclasses',        label: 'Ingress Classes',        icon: TagIcon,                   defaultSection: 'network' },
    'networkpolicies':       { id: 'networkpolicies',       label: 'Network Policies',       icon: ShieldCheckIcon,           defaultSection: 'network' },
    'portforwards':          { id: 'portforwards',          label: 'Port Forwards',          icon: SignalIcon,                defaultSection: 'network' },
    'ingressforwards':       { id: 'ingressforwards',       label: 'Ingress Forwards',       icon: ArrowsRightLeftIcon,       defaultSection: 'network', plugin: 'ingress-forwarding' },
    'pvcs':                  { id: 'pvcs',                  label: 'PVCs',                   icon: CircleStackIcon,           defaultSection: 'storage' },
    'pvs':                   { id: 'pvs',                   label: 'PVs',                    icon: ServerStackIcon,           defaultSection: 'storage' },
    'storageclasses':        { id: 'storageclasses',        label: 'Storage Classes',        icon: ServerIcon,                defaultSection: 'storage' },
    'csidrivers':            { id: 'csidrivers',            label: 'CSI Drivers',            icon: CpuChipIcon,               defaultSection: 'storage' },
    'csinodes':              { id: 'csinodes',              label: 'CSI Nodes',              icon: ServerIcon,                defaultSection: 'storage' },
    ...helmMenu,
    'serviceaccounts':       { id: 'serviceaccounts',       label: 'Service Accounts',       icon: UserIcon,                  defaultSection: 'access-control' },
    'roles':                 { id: 'roles',                 label: 'Roles',                  icon: KeyIcon,                   defaultSection: 'access-control' },
    'clusterroles':          { id: 'clusterroles',          label: 'Cluster Roles',          icon: KeyIcon,                   defaultSection: 'access-control' },
    'rolebindings':          { id: 'rolebindings',          label: 'Role Bindings',          icon: LinkIcon,                  defaultSection: 'access-control' },
    'clusterrolebindings':   { id: 'clusterrolebindings',   label: 'Cluster Role Bindings',  icon: LinkIcon,                  defaultSection: 'access-control' },
    'validatingwebhooks':    { id: 'validatingwebhooks',    label: 'Validating Webhooks',    icon: ShieldCheckIcon,           defaultSection: 'admission-control' },
    'mutatingwebhooks':      { id: 'mutatingwebhooks',      label: 'Mutating Webhooks',      icon: FingerPrintIcon,           defaultSection: 'admission-control' },
    'flow-timeline':         { id: 'flow-timeline',         label: 'Flow Timeline',          icon: ClockIcon,                 defaultSection: 'diagnostics', plugin: 'flow-timeline' },
    'multi-log-viewer':      { id: 'multi-log-viewer',      label: 'Multi-Pod Logs',         icon: DocumentTextIcon,          defaultSection: 'diagnostics', plugin: 'multi-log-viewer' },
    'resource-diff':         { id: 'resource-diff',         label: 'Resource Diff',          icon: ArrowsRightLeftIcon,       defaultSection: 'diagnostics', plugin: 'resource-diff' },
    'rbac-checker':          { id: 'rbac-checker',          label: 'RBAC Checker',           icon: ShieldCheckIcon,           defaultSection: 'diagnostics', plugin: 'rbac-checker' },
    'issue-detector':        { id: 'issue-detector',        label: 'Issue Detector',         icon: BugAntIcon,                defaultSection: 'diagnostics', plugin: 'issue-detector' },
    'scratchpad':            { id: 'scratchpad',            label: 'Scratch Pad',            icon: PencilSquareIcon,          defaultSection: 'diagnostics', plugin: 'scratchpad' },
    'embedded-browser':      { id: 'embedded-browser',      label: 'Embedded Browser',       icon: GlobeAltIcon,              defaultSection: 'diagnostics', plugin: 'embedded-browser' },
    // Custom Resources "Definitions" is a special entry
    'crds':                  { id: 'crds',                  label: 'Definitions',            icon: PuzzlePieceIcon,           defaultSection: 'custom-resources' },
};

// ---- Reconciliation ----

export interface ReconcileResult {
    sections: SidebarLayoutSection[];
    /** Items that were new and defaultHidden — caller should persist these into excludedItems */
    newExcluded: string[];
}

/**
 * Reconcile a stored layout with the current item registry.
 * - Removed items (no longer in registry) are pruned.
 * - Items in excludedItems are treated as intentionally hidden (not re-injected).
 * - Truly new items (not in layout, not in excludedItems):
 *   - defaultHidden → added to newExcluded (caller should persist)
 *   - otherwise → auto-injected into their default section
 * - Fixed sections are always present.
 */
export function reconcileLayout(
    storedLayout: SidebarLayoutSection[],
    excludedItems?: string[],
    menu = ALL_MENU_ITEMS,
): ReconcileResult {
    const excluded = new Set(excludedItems ?? []);

    const result = storedLayout
        .map(section => ({
            ...section,
            items: section.items.filter(id => Object.prototype.hasOwnProperty.call(menu, id)),
        }))
        .filter(section => section.items.length > 0 || section.isCustom || FIXED_SECTION_IDS.has(section.id));

    // Ensure fixed sections are always present
    for (const fixedId of FIXED_SECTION_IDS) {
        if (!result.find(s => s.id === fixedId)) {
            const defaultSec = DEFAULT_MENU_SECTIONS.find(s => s.id === fixedId);
            if (defaultSec) {
                result.push({
                    id: defaultSec.id,
                    title: defaultSec.title,
                    items: [...defaultSec.items],
                });
            }
        }
    }

    // Collect IDs already in sections
    const resultItemIds = new Set<string>();
    for (const section of result) {
        for (const id of section.items) resultItemIds.add(id);
    }

    // For each registry item, decide: visible, excluded, or truly new
    const newExcluded: string[] = [];
    for (const [id, def] of Object.entries(menu)) {
        if (resultItemIds.has(id) || excluded.has(id) || id === 'crds') continue;
        // Truly new item
        if (def.defaultHidden) {
            newExcluded.push(id);
        } else {
            const targetSection = result.find(s => s.id === def.defaultSection);
            if (targetSection) {
                targetSection.items.push(id);
            } else if (id.startsWith('local:')) {
                // The user may have moved every built-in tool out of Diagnostics.
                result.push({ id: 'diagnostics', title: 'Diagnostics', items: [id] });
            }
        }
    }

    return { sections: result, newExcluded };
}

/**
 * Convert DEFAULT_MENU_SECTIONS into SidebarLayoutSection[] format
 * (they're already compatible, just ensure the type)
 */
export function getDefaultLayout(menu = ALL_MENU_ITEMS): SidebarLayoutSection[] {
    const layout = DEFAULT_MENU_SECTIONS.map(s => ({
        id: s.id,
        title: s.title,
        items: [...s.items],
    }));
    layout.find(s => s.id === 'diagnostics')?.items.push(...Object.keys(menu).filter(id => id.startsWith('local:')));
    return layout;
}

/**
 * Get all item IDs that are visible in a layout
 */
export function getVisibleItemIds(layout: SidebarLayoutSection[]): Set<string> {
    const visible = new Set<string>();
    for (const section of layout) {
        for (const itemId of section.items) {
            visible.add(itemId);
        }
    }
    return visible;
}

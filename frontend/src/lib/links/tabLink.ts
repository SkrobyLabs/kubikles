/**
 * What a bottom tab shows, for Kubikles links: the object, the action (details, edit, logs...)
 * and the list view the object lives in. Tabs opened from list actions describe this through
 * resourceMeta and actionLabel; a tab can also give it explicitly (linkTarget).
 */

import type { LinkAction } from './codec';
import { actionFromLabel, normalizeKind, viewForKind } from './kinds';
import { ALL_PODS } from '~/constants/logs';

export interface TabLinkTarget {
    kind: string;
    view: string;
    action: LinkAction;
    namespace?: string;
    name: string;
    /** Container of a tab bound to one container (a shell opened from the containers list). */
    container?: string;
}

export interface TabDescription {
    id: string;
    actionLabel?: string;
    resourceMeta?: { kind: string; name: string; namespace?: string };
}

// Some tabs carry no action label; their ids start with the action ('deps-...', 'logs-...').
export function actionFromTabId(id: string): LinkAction | undefined {
    if (id.startsWith('deps-')) return 'deps';
    if (id.startsWith('yaml-') || id.includes('-cr-yaml-') || id.startsWith('crd-')) return 'edit';
    if (id.startsWith('details-')) return 'details';
    if (id.startsWith('logs-')) return 'logs';
    return undefined;
}

/** Tab ids of custom resource tabs ('details-cr-...', '...-cr-yaml-...'). */
export function isCustomResourceTabId(id: string): boolean {
    return id.startsWith('details-cr-') || id.includes('-cr-yaml-');
}

/**
 * The link target of a tab, or undefined when a link cannot reopen it: no object, no known
 * action, or no list view for the kind (a link must say where the object is listed).
 */
export function deriveTabLink(tab: TabDescription): TabLinkTarget | undefined {
    // A custom resource tab must name its view (linkTarget): its Kind can share the name of a
    // built-in kind (a Knative Service is not a core Service).
    if (isCustomResourceTabId(tab.id)) return undefined;
    const kind = normalizeKind(tab.resourceMeta?.kind);
    const name = tab.resourceMeta?.name;
    const action = tab.actionLabel ? actionFromLabel(tab.actionLabel) : actionFromTabId(tab.id);
    if (!kind || !name || !action || name === ALL_PODS) return undefined;
    const view = viewForKind(kind);
    if (!view) return undefined;
    return { kind, view, action, namespace: tab.resourceMeta?.namespace || undefined, name };
}

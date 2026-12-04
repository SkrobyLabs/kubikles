import React from 'react';
import { EllipsisVerticalIcon } from '@heroicons/react/24/outline';
import MenuBound from '~/components/shared/MenuBound';
import { formatAge } from '~/utils/formatting';
import { defineViewColumns, type ViewColumn } from '~/lib/views/viewColumns';
import CRDActionsMenu from './CRDActionsMenu';
import type { CrdBadgeKind } from './semantics';

/** Columns whose cells other columns render from; always projected. */
export const CRD_PINNED_COLUMNS = ['versionBadges'] as const;

/** Schema columns the list hides until the user shows them. */
export const CRD_HIDDEN_BY_DEFAULT = ['versionBadges'] as const;

const MAX_BADGES = 3;

const BADGE_CLASS: Record<CrdBadgeKind, string> = {
    storage: 'bg-blue-500/20 text-blue-400',
    deprecated: 'bg-yellow-500/20 text-yellow-400',
    served: 'bg-gray-500/20 text-gray-400',
};

const BADGE_TITLE: Record<CrdBadgeKind, string> = { storage: 'Storage version', deprecated: 'Deprecated', served: 'Served' };

/** The Version column: storage first, then served, then deprecated, at most three badges and a "+n" for the rest. */
export function renderVersionBadges(badges: Array<{ name: string; kind: CrdBadgeKind }>): React.ReactNode {
    const display = badges.slice(0, MAX_BADGES);
    const remaining = badges.length - MAX_BADGES;
    return (
        <div className="flex flex-wrap gap-1 max-w-[200px]">
            {display.map((v, i) => (
                <span key={`${v.name}-${i}`} className={`text-xs px-1.5 py-0.5 rounded ${BADGE_CLASS[v.kind]}`} title={BADGE_TITLE[v.kind]}>
                    {v.name}
                </span>
            ))}
            {remaining > 0 && <span className="text-xs text-gray-500">+{remaining}</span>}
        </div>
    );
}

/** Parses the versionBadges cell ([[name, kind], ...] as JSON, '' without versions). */
export function parseVersionBadges(cell: string | null | undefined): Array<{ name: string; kind: CrdBadgeKind }> {
    if (!cell) return [];
    try {
        return (JSON.parse(cell) as Array<[string, CrdBadgeKind]>).map(([name, kind]) => ({ name, kind }));
    } catch {
        return [];
    }
}

export interface CRDViewColumnDeps {
    onEditYaml: (item: any) => void;
    onDelete: (item: any) => void;
}

/** Presentation of the windowed CustomResourceDefinition list. */
export function buildCRDViewColumns(deps: CRDViewColumnDeps): ViewColumn[] {
    return defineViewColumns('crds', [
        { key: 'resource', label: 'Resource', render: item => item.cells.resource || '-' },
        { key: 'group', label: 'Group', render: item => item.cells.group || '-' },
        { key: 'version', label: 'Version', render: item => renderVersionBadges(parseVersionBadges(item.cells.versionBadges)) },
        { key: 'scope', label: 'Scope', render: item => item.cells.scope || '-' },
        { key: 'age', label: 'Age', render: item => formatAge(item.cells.age ?? undefined) },
        { key: 'versionBadges', label: 'Version Badges', defaultHidden: true, render: item => item.cells.versionBadges },
    ], [{
        key: 'actions',
        label: <EllipsisVerticalIcon className="h-5 w-5" />,
        align: 'center',
        render: (item: any) => (
            <MenuBound
                as={CRDActionsMenu}
                menuId={`crd-${item.metadata.uid}`}
                crd={item}
                onEditYaml={deps.onEditYaml}
                onDelete={deps.onDelete}
            />
        ),
        isColumnSelector: true,
        disableSort: true,
    }]);
}

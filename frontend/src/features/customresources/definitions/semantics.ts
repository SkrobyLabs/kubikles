import type { SemanticsMap } from '~/utils/columnSemantics';

const versionsOf = (crd: any): any[] => crd.spec?.versions || [];

/** The storage version's name as the Version column sorts and filters by it, '-' without one. */
export const crdStorageVersion = (crd: any): string => versionsOf(crd).find((v: any) => v.storage)?.name || '-';

export type CrdBadgeKind = 'storage' | 'deprecated' | 'served';

/**
 * The versions the Version column draws as badges, in order: the storage version first, then the
 * served ones that are neither storage nor deprecated, then every served deprecated one (a storage
 * version that is also served and deprecated therefore appears twice, as it always did).
 */
export const crdVersionBadges = (crd: any): Array<{ name: string; kind: CrdBadgeKind }> => {
    const versions = versionsOf(crd);
    const kind = (v: any): CrdBadgeKind => (v.storage ? 'storage' : v.deprecated ? 'deprecated' : 'served');
    const storageVersion = versions.find((v: any) => v.storage);
    const served = versions.filter((v: any) => v.served && !v.storage && !v.deprecated);
    const deprecated = versions.filter((v: any) => v.served && v.deprecated);
    return [...(storageVersion ? [storageVersion] : []), ...served, ...deprecated].map(v => ({ name: v.name, kind: kind(v) }));
};

/** The view's display-only cell for the badges: JSON [[name, kind], ...], '' without any. */
export const crdVersionBadgesText = (crd: any): string => {
    const badges = crdVersionBadges(crd);
    return badges.length === 0 ? '' : JSON.stringify(badges.map(b => [b.name, b.kind]));
};

/** Sort/filter semantics of the CustomResourceDefinition list columns. */
export const crdSemantics = {
    resource: { getValue: (crd: any) => crd.spec?.names?.kind || '' },
    group: { getValue: (crd: any) => crd.spec?.group || '' },
    version: { getValue: crdStorageVersion },
    scope: { getValue: (crd: any) => crd.spec?.scope || '' },
    age: { getValue: (crd: any) => crd.metadata?.creationTimestamp },
    /** Not a column of the list: the view's display-only cell behind the Version badges. */
    versionBadges: { getValue: crdVersionBadgesText, filterable: false },
} satisfies SemanticsMap;

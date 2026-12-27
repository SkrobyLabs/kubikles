import { ArchiveBoxIcon, WrenchScrewdriverIcon } from '@heroicons/react/24/outline';
import type { MenuItemDef } from '~/constants/menuStructure';

// Stable metadata keeps saved positions and custom names valid while disabled.
// The components and their Helm clients are separate, lazy imports.
export const helmMenu = {
    helmreleases: { id: 'helmreleases', label: 'Releases', icon: WrenchScrewdriverIcon, defaultSection: 'helm', plugin: 'helm' },
    helmrepos: { id: 'helmrepos', label: 'Chart Sources', icon: ArchiveBoxIcon, defaultSection: 'helm', plugin: 'helm' },
} satisfies Record<string, MenuItemDef>;

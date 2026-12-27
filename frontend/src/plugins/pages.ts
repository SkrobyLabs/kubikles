import { useMemo } from 'react';
import { CommandLineIcon } from '@heroicons/react/24/outline';
import { ALL_MENU_ITEMS, FIXED_SECTION_IDS, type SidebarLayoutSection } from '~/constants/menuStructure';
import { usePlugins } from './PluginHost';
import type { PluginRuntime, PluginStatus, PluginUI } from './runtime';

export function pluginPages(active: PluginRuntime['active'], statuses: PluginStatus[] = []) {
    // Keep disabled entries for layout editing, without changing the static
    // menu shared by other windows, contexts and tests.
    const menu = { ...ALL_MENU_ITEMS };
    for (const { id, local, name, uiError } of statuses) {
        if (!local || uiError || !id.startsWith('local:') || id in menu) continue;
        if (local.kind !== 'text-editor' && local.kind !== 'wasm-tool') continue;
        const icon = local.kind === 'wasm-tool' ? CommandLineIcon : ALL_MENU_ITEMS.scratchpad.icon;
        menu[id] = { id, label: name, icon, defaultSection: 'diagnostics', plugin: id };
    }
    const pages = new Map<string, NonNullable<PluginUI['pages']>[string]>();
    const keepMounted = new Set<string>();
    const offline = new Set<string>();
    for (const plugin of active) {
        for (const [id, Page] of Object.entries(plugin.pages ?? {})) {
            if (menu[id]?.plugin !== plugin.id) continue;
            pages.set(id, Page);
            if (plugin.keepPagesMounted) keepMounted.add(id);
            if (plugin.offlinePages) offline.add(id);
        }
    }
    const available = (id: string) => pages.has(id) || (!id.startsWith('local:') && !menu[id]?.plugin);

    // Always edit and persist the full layout. Filter only what users can see.
    function visibleSections(layout: SidebarLayoutSection[]) {
        return layout.map(section => ({
            ...section, items: section.items.filter(available),
        })).filter(section => section.items.length || section.isCustom || FIXED_SECTION_IDS.has(section.id));
    }

    const isActive = (id: string) => active.some(plugin => plugin.id === id);
    return { menu, pages, keepMounted, offline, available, visibleSections, isActive };
}

export function usePluginPages() {
    const { active, statuses } = usePlugins();
    return useMemo(() => pluginPages(active, statuses), [active, statuses]);
}

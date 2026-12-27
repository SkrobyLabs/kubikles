import { useMemo } from 'react';
import { getDefaultLayout, reconcileLayout } from '~/constants/menuStructure';
import { useConfig } from '~/context/ConfigContext';
import { usePluginPages } from '~/plugins/pages';

// The sidebar and command palette must agree about hidden and disabled pages.
export function useMenuLayout() {
    const { config } = useConfig();
    const { layout, excludedItems } = config.ui.sidebar ?? {};
    const { menu, visibleSections } = usePluginPages();
    return useMemo(() => {
        const result = layout
            ? reconcileLayout(layout, excludedItems, menu)
            : { sections: getDefaultLayout(menu), newExcluded: [] };
        return { menu, sections: visibleSections(result.sections), newExcluded: result.newExcluded };
    }, [layout, excludedItems, visibleSections, menu]);
}

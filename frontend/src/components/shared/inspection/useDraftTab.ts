import { useContext, useLayoutEffect } from 'react';
import { TabIdContext } from '~/context/TabIdContext';
import { useUI } from '~/context';

// Draft data stays in the mounted editor. Only the dirty flag lives in the tab list.
export function useDraftTab(dirty: boolean) {
    const id = useContext(TabIdContext);
    const { setBottomTabs } = useUI();
    useLayoutEffect(() => {
        if (!id) return;
        setBottomTabs(tabs => {
            if (!tabs.some(t => t.id === id && !!t.hasDraft !== dirty)) return tabs;
            return tabs.map(tab => tab.id === id ? { ...tab, hasDraft: dirty } : tab);
        });
    }, [dirty, id, setBottomTabs]);
    return id;
}

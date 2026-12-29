import { useEffect, useState } from 'react';
import { GetLocalPluginManager } from 'wailsjs/go/app/App';
import { isInServerMode } from '~/lib/wailsjs-adapter/runtime/runtime';
import { desktopBridge } from '~/lib/wailsjs-adapter/desktop';
import type { app } from 'wailsjs/go/models';
import type { PluginStatus } from './runtime';

export type CatalogItem = Omit<app.LocalPluginListing, 'releases'> & {
    releases: app.LocalPluginRelease[];
};
type Manager = Omit<app.LocalPluginManager, 'catalog'> & { catalog: CatalogItem[] };
export type ManagerState = {
    manager?: Manager;
    error: string;
    refresh: () => void;
};

// Keep Settings search and the plugin manager on the same desktop snapshot.
// A slower response from before a change must never overwrite newer state.
export function usePluginManager(plugins: PluginStatus[], needed: boolean): ManagerState | undefined {
    const desktop = typeof window !== 'undefined' && !isInServerMode() && !desktopBridge()?.tab;
    const [manager, setManager] = useState<Manager>();
    const [error, setError] = useState('');
    const [attempt, retry] = useState(0);

    useEffect(() => {
        if (!desktop || !needed) return;
        let current = true;
        GetLocalPluginManager().then((info: app.LocalPluginManager) => {
            if (!current) return;
            setManager({
                ...info,
                catalog: (info.catalog ?? []).map(item => ({ ...item, releases: item.releases ?? [] })),
            });
            setError('');
        }).catch((err: unknown) => {
            if (!current) return;
            setManager(undefined);
            setError('Could not load the plugin catalog. ' + (err instanceof Error ? err.message : String(err)));
        });
        return () => { current = false; };
    }, [plugins, desktop, needed, attempt]);

    return desktop ? { manager, error, refresh: () => retry(value => value + 1) } : undefined;
}

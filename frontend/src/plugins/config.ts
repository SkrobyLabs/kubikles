import { useMemo, useState } from 'react';
import { configSchema } from '~/config/configSchema';
import { pluginCatalog } from './catalog';
import { usePlugins } from './PluginHost';
import type { PluginRuntime } from './runtime';

// Each bundled plugin owns its ID as a top-level configuration namespace.
// Inactive modules do not need to load to preserve their original settings.
export function splitPluginConfig(config: object, active: PluginRuntime['active']) {
    const visible: Record<string, unknown> = { ...config };
    const hidden: Record<string, unknown> = {};
    for (const id of Object.keys(pluginCatalog)) {
        if (id in visible && !active.some(plugin => plugin.id === id && plugin.settings)) {
            hidden[id] = visible[id];
            delete visible[id];
        }
    }
    return { visible, hidden };
}

// The runtime rejects live plugins that declare settings. Keep schema and
// defaults stable so a live toggle cannot replay a settings deep link.
export function useSettingsPlugins() {
    const { active } = usePlugins();
    const [plugins] = useState(() => active.filter(plugin => plugin.settings));
    return plugins;
}

export function useSettingsSchema() {
    const active = useSettingsPlugins();
    return useMemo(() => {
        const schema = { ...configSchema };
        for (const plugin of active) {
            if (plugin.settings) schema[plugin.id] = plugin.settings.schema;
        }
        return schema;
    }, [active]);
}

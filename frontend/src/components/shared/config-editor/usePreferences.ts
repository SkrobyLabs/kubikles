import { useCallback, useEffect, useMemo, useState } from 'react';
import { useConfig, useTheme } from '~/context';
import { useSettingsSchema } from '~/plugins/config';
import { preferences, type Settings } from './preferences';

const readZoom = () => Number(localStorage.getItem('kubikles-zoom-level')) || 1;
const setZoom = (detail: number) => window.dispatchEvent(new CustomEvent('zoom:apply', { detail }));

// Theme and zoom have separate owners. Join them for display and reset, but
// don't copy them into the persisted config or make a second source of truth.
export function usePreferences() {
    const base = useSettingsSchema();
    const { config, defaultConfig, setConfig, resetConfig, updateConfig } = useConfig();
    const { currentTheme, themes, uiFont, monoFont, uiFonts, monoFonts, switchTheme, setUiFont, setMonoFont } = useTheme();
    const [zoom, updateZoom] = useState(readZoom);
    useEffect(() => {
        const changed = () => updateZoom(readZoom());
        window.addEventListener('zoom:changed', changed);
        return () => window.removeEventListener('zoom:changed', changed);
    }, []);

    const schema = useMemo(() => {
        const options = (rows: { id: string; name: string }[]) => rows.map(row => ({ value: row.id, label: row.name }));
        const section = base.ui;
        return {
            ...base,
            ui: {
                ...section,
                sidebar: {
                    ...section.sidebar,
                    excludedItems: { type: 'hidden', label: 'Hidden pages', description: 'Pages hidden from the sidebar and commands.' },
                },
                theme: { ...section.theme, options: options(themes) },
                fonts: {
                    ...section.fonts,
                    uiFont: { ...section.fonts.uiFont, options: options(uiFonts) },
                    monoFont: { ...section.fonts.monoFont, options: options(monoFonts) },
                },
            },
        } as Settings;
    }, [base, themes, uiFonts, monoFonts]);
    const values = useMemo(() => ({
        ...config,
        ui: { ...config.ui, theme: currentTheme?.id ?? schema.ui.theme.default, zoomLevel: Math.round(zoom * 100) / 100, fonts: { uiFont, monoFont } },
    }), [config, currentTheme, zoom, uiFont, monoFont, schema]);
    const rows = useMemo(() => preferences(values, defaultConfig, schema), [values, defaultConfig, schema]);
    const changes = useMemo(() => rows.filter(row => row.changed), [rows]);
    const change = useCallback((path: string, value: any) => {
        switch (path) {
            case 'ui.theme': void switchTheme(value); break;
            case 'ui.zoomLevel': setZoom(value); break;
            case 'ui.fonts.uiFont': setUiFont(value); break;
            case 'ui.fonts.monoFont': setMonoFont(value); break;
            default: setConfig(path, value);
        }
    }, [setConfig, switchTheme, setUiFont, setMonoFont]);

    const reset = () => {
        resetConfig();
        for (const row of changes) if (row.field.source) change(row.path, row.initial);
    };

    const apply = (data: Settings) => {
        const { theme, zoomLevel, fonts, ...ui } = data.ui ?? {};
        updateConfig({ ...data, ui } as typeof config);
        for (const [path, value] of Object.entries({
            'ui.theme': theme, 'ui.zoomLevel': zoomLevel, 'ui.fonts.uiFont': fonts?.uiFont, 'ui.fonts.monoFont': fonts?.monoFont,
        })) {
            const row = rows.find(item => item.path === path);
            if (row && (value ?? row.initial) !== row.value) change(path, value ?? row.initial);
        }
    };

    return { schema, values, rows, changes, change, reset, apply };
}

export type PreferenceSource = ReturnType<typeof usePreferences>;

import { diagnosticText } from '~/utils/diagnosticText';

export type Settings = Record<string, any>;
export type Preference = {
    path: string;
    section: string;
    field: Settings;
    value: unknown;
    initial: unknown;
    changed: boolean;
};

export function readSetting(source: Settings, path: string) {
    return path.split('.').reduce((object, key) =>
        object && Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined, source as any);
}

export function equalSetting(a: unknown, b: unknown, path?: string) {
    if (a === b) return true;
    if (path !== 'kubernetes.extraKubeconfigPaths' && Array.isArray(a) && Array.isArray(b) && a.every(s => typeof s === 'string') && b.every(s => typeof s === 'string')) {
        return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
    }
    return JSON.stringify(a) === JSON.stringify(b);
}

// Schema-only rows (such as keyring actions and directory lookups) aren't
// settings. Include real values without visual controls, including plugin maps.
export function preferences(config: Settings, defaults: Settings, schema: Settings): Preference[] {
    const rows: Preference[] = [];
    function visit(prefix: string, current: Settings, initial: Settings, fields: Settings) {
        const keys = new Set([...Object.keys(fields), ...Object.keys(initial), ...Object.keys(current)]);
        for (const key of keys) {
            if (key === '_meta') continue;
            const meta = fields[key] ?? {};
            if (['readonly', 'apiKey', 'aiProviderPanel'].includes(meta.type)) continue;
            const path = prefix ? `${prefix}.${key}` : key;
            const value = current[key];
            const base = initial[key] ?? meta.default;
            if (meta._meta?.isNested || !prefix) {
                visit(path, value ?? {}, base ?? {}, meta);
                continue;
            }
            if (!meta.type && value === undefined && base === undefined) continue;
            const resolved = value === undefined ? base : value;
            rows.push({ path, section: path.split('.')[0], value: resolved, initial: base,
                field: meta, changed: !equalSetting(resolved, base, path) });
        }
    }
    visit('', config, defaults, schema);
    return rows;
}

export function displaySetting(path: string, value: unknown) {
    if (value === undefined) return 'Unset';
    if (/(?:password|token|api.?key|secret|authorization|credential|bearer|private.?key)/i.test(path)) return '[masked]';
    if (typeof value === 'boolean') return value ? 'On' : 'Off';
    if (value === '') return 'Empty';
    return diagnosticText(typeof value === 'string' ? value : JSON.stringify(value, (key, nested) =>
        /(?:password|token|api.?key|secret|authorization|credential|bearer|private.?key)/i.test(key) ? '[masked]' : nested));
}

export type ConnectionDefaults = {
    apiTimeoutMs: number;
    metricsPollIntervalMs: number;
    connectionTestTimeoutSeconds: number;
    nodeDebugImage: string;
};
export type ContextOverrides = Record<string, Partial<ConnectionDefaults>>;
export type ConnectionKey = keyof ConnectionDefaults;

// Context names can contain dots. Treat the name as a single map key and
// never interpolate it into the dotted settings path.
export function connectionSetting<K extends ConnectionKey>(
    read: (path: string) => unknown, name: string, key: K,
): ConnectionDefaults[K] | undefined {
    const overrides = read('kubernetes.contextOverrides') as ContextOverrides | undefined;
    const context = overrides && Object.prototype.hasOwnProperty.call(overrides, name) ? overrides[name] : undefined;
    return context?.[key] ?? read('kubernetes.' + key) as ConnectionDefaults[K] | undefined;
}

export function overrideSetting<K extends ConnectionKey>(overrides: ContextOverrides, name: string, key: K, value: ConnectionDefaults[K] | undefined) {
    const next = { ...overrides };
    const fields = { ...next[name] };
    if (value === undefined) delete fields[key];
    else fields[key] = value;
    if (Object.keys(fields).length) next[name] = fields;
    else delete next[name];
    return next;
}

export function checkOverrides(values: ContextOverrides = {}) {
    return Object.fromEntries(Object.entries(values).flatMap(([name, row]) =>
        row.connectionTestTimeoutSeconds ? [[name, row.connectionTestTimeoutSeconds]] : []));
}

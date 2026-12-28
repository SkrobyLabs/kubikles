import { expect, it } from 'vitest';
import { checkOverrides, connectionSetting, overrideSetting } from './contextPreferences';

it('isolates dotted context names and falls back to desktop settings after reset', () => {
    const one = overrideSetting({}, 'work.east', 'metricsPollIntervalMs', 6000);
    const both = overrideSetting(one, 'work.east', 'connectionTestTimeoutSeconds', 8);
    const read = (path: string) => path === 'kubernetes.contextOverrides' ? both : 30000;
    expect(connectionSetting(read, 'work', 'metricsPollIntervalMs')).toBe(30000);
    expect(connectionSetting(read, 'work.east', 'metricsPollIntervalMs')).toBe(6000);
    expect(connectionSetting(read, 'work.east', 'apiTimeoutMs')).toBe(30000);
    expect(checkOverrides(both)).toEqual({ 'work.east': 8 });
    expect(overrideSetting(both, 'work.east', 'connectionTestTimeoutSeconds', undefined)).toEqual(one);
    expect(overrideSetting(one, 'work.east', 'metricsPollIntervalMs', undefined)).toEqual({});
    expect(checkOverrides(one)).toEqual({});
});

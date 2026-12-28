import { createContext } from 'react';

export const resourceMeterModes = ['bar', 'value', 'bar-value'] as const;
export type ResourceMeterMode = typeof resourceMeterModes[number];
export const defaultResourceMeterMode: ResourceMeterMode = 'bar-value';

// Virtualized cells subscribe only to this preference, so unrelated settings
// edits don't invalidate every visible CPU and memory reading.
export const ResourceMeterModeContext = createContext<ResourceMeterMode>(defaultResourceMeterMode);

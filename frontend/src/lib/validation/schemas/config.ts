import { z } from 'zod';
import { resourceMeterModes } from '~/config/resourceMeter';

/**
 * Zod schema for app configuration validation
 * Mirrors the structure in ConfigContext.tsx but provides runtime validation
 */

// Log search config
const logSearchConfigSchema = z.object({
  debounceMs: z.number().int().min(0).max(2000).optional(),
  searchOnEnter: z.boolean().optional(),
  useRegex: z.boolean().optional(),
  filterOnly: z.boolean().optional(),
  contextLinesBefore: z.number().int().min(0).max(20).optional(),
  contextLinesAfter: z.number().int().min(0).max(20).optional(),
});

// Logs config
const logsConfigSchema = z.object({
  liveLines: z.number().int().min(1000).max(50000).optional(),
  lineWrap: z.boolean().optional(),
  showTimestamps: z.boolean().optional(),
  position: z.enum(['start', 'end', 'all']).optional(),
  search: logSearchConfigSchema.optional(),
});

// AI config
const aiConfigSchema = z.object({
  model: z.string().optional(),
  codexEffort: z.enum(['default', 'low', 'medium', 'high', 'xhigh']).optional(),
  claudeEffort: z.enum(['default', 'low', 'medium', 'high']).optional(),
  geminiApprovalMode: z.enum(['default', 'plan']).optional(),
  providerBlockedTools: z.record(z.string().min(1), z.array(z.string().min(1))).optional(),
  providerModels: z.record(z.string(), z.string()).optional(),
  panelWidth: z.number().int().min(280).max(800).optional(),
  requestTimeout: z.number().int().min(1).max(60).optional(),
  allowedTools: z.array(z.string()).optional(),
  commandAllowlist: z.array(z.string()).optional(),
  bedrock: z.object({
    profile: z.string().optional(),
    region: z.string().optional(),
  }).optional(),
  vertex: z.object({
    project: z.string().optional(),
    region: z.string().optional(),
  }).optional(),
});

// Sidebar layout section
const sidebarLayoutSectionSchema = z.strictObject({
  id: z.string().trim().min(1),
  title: z.string().trim().min(1),
  items: z.array(z.string()),
  isCustom: z.boolean().optional(),
  itemLabels: z.record(z.string(), z.string()).optional(),
});

// Sidebar config
const sidebarConfigSchema = z.object({
  layout: z.array(sidebarLayoutSectionSchema).superRefine((layout, ctx) => {
    const pages = new Set<string>();
    const groups = new Set<string>();
    layout.forEach((section, index) => {
      if (groups.has(section.id)) ctx.addIssue({ code: 'custom', path: [index, 'id'], message: 'Duplicate sidebar group' });
      groups.add(section.id);
      const fixed = section.id === 'custom-resources';
      if (fixed && (section.title !== 'Custom Resources' || section.items.length !== 1 || section.items[0] !== 'crds')) {
        ctx.addIssue({ code: 'custom', path: [index], message: 'Custom Resources must contain only Definitions' });
      }
      section.items.forEach((page, i) => {
        if ((!fixed && page === 'crds') || pages.has(page) || !page.trim()) {
          ctx.addIssue({ code: 'custom', path: [index, 'items', i], message: 'Duplicate, reserved or blank page' });
        }
        pages.add(page);
      });
    });
  }).optional(),
  excludedItems: z.array(z.string().refine(item => item !== 'crds', 'Definitions is required')).optional(),
});

// UI config
const uiConfigSchema = z.object({
  theme: z.string().optional(),
  zoomLevel: z.number().min(0.5).max(2).optional(),
  fonts: z.object({
    uiFont: z.string().optional(),
    monoFont: z.string().optional(),
  }).optional(),
  compactRows: z.boolean().optional(),
  resourceMeterMode: z.enum(resourceMeterModes).optional(),
  searchDebounceMs: z.number().int().min(0).max(1000).optional(),
  copyFeedbackMs: z.number().int().min(500).max(5000).optional(),
  scrollZoomEnabled: z.boolean().optional(),
  showTabIcons: z.boolean().optional(),
  largeDatasetThreshold: z.number().int().min(1000).max(500000).optional(),
  sidebar: sidebarConfigSchema.optional(),
});

// Kubernetes config
const connectionFields = z.strictObject({
  apiTimeoutMs: z.number().int().min(10000).max(300000).optional(),
  metricsPollIntervalMs: z.number().int().min(5000).max(300000).optional(),
  connectionTestTimeoutSeconds: z.number().int().min(1).max(30).optional(),
  nodeDebugImage: z.string().trim().min(1).optional(),
});

const kubernetesConfigSchema = z.object({
  ...connectionFields.shape,
  contextOverrides: z.record(z.string().min(1), connectionFields).optional(),
  extraKubeconfigPaths: z.array(z.string().trim().min(1)).optional(),
});

// Metrics config
const metricsConfigSchema = z.object({
  preferredSource: z.enum(['auto', 'k8s', 'prometheus', 'victoriametrics']).optional(),
});

// Performance config
const performanceConfigSchema = z.object({
  pollIntervalMs: z.number().int().min(500).max(10000).optional(),
  eventCoalescerMs: z.number().int().min(1).max(100).optional(),
  enableRequestCancellation: z.boolean().optional(),
  forceHttp1: z.boolean().optional(),
  clientPoolSize: z.number().int().min(0).max(10).optional(),
  bulkTransport: z.enum(['auto', 'off']).optional(),
  viewStore: z.boolean().optional(),
  viewWorker: z.enum(['auto', 'off']).optional(),
  legacyEventDedupe: z.boolean().optional(),
});

// Debug config
const debugConfigSchema = z.object({
  showDebugIcon: z.boolean().optional(),
  showLogSourceMarkers: z.boolean().optional(),
});

/**
 * Complete app config schema
 * All fields are optional since we deep-merge with defaults
 */
export const appConfigSchema = z.object({
  app: z.object({
    startup: z.enum(['last', 'tabs', 'pick']).optional(),
    restorePins: z.boolean().optional(),
  }).optional(),
  logs: logsConfigSchema.optional(),
  ai: aiConfigSchema.optional(),
  ui: uiConfigSchema.optional(),
  kubernetes: kubernetesConfigSchema.optional(),
  metrics: metricsConfigSchema.optional(),
  performance: performanceConfigSchema.optional(),
  debug: debugConfigSchema.optional(),
});

export type AppConfigValidated = z.infer<typeof appConfigSchema>;

/**
 * Validate config with graceful degradation
 * Returns validated config or null if validation fails
 */
export function validateConfig(config: unknown): {
  valid: boolean;
  data: AppConfigValidated | null;
  issues: z.ZodIssue[];
} {
  const result = appConfigSchema.safeParse(config);
  if (result.success) {
    return { valid: true, data: result.data, issues: [] };
  }
  return { valid: false, data: null, issues: result.error.issues };
}

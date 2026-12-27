// Helpers for the Settings → AI provider panel.

export interface AIProviderInfo {
    id: string;
    name: string;
    vendor: string;
    accessMode: string;
    cliArgs?: string[];
    endpoint?: string;
    available: boolean;
    status: string;
}

export interface AIModelOptionLike {
    value: string;
    provider: string;
}

export const VENDOR_ORDER = ['claude', 'openai', 'gemini', 'deepseek'];
const ACCESS_MODE_ORDER = ['api', 'cli', 'vertex', 'bedrock'];

export const VENDOR_LABELS: Record<string, string> = {
    claude: 'Claude',
    openai: 'OpenAI',
    gemini: 'Gemini',
    deepseek: 'DeepSeek',
};

export const ACCESS_MODE_LABELS: Record<string, string> = {
    api: 'API key',
    cli: 'CLI',
    vertex: 'Vertex AI',
    bedrock: 'Amazon Bedrock',
};

// The provider the chat falls back to when ai.model has no provider prefix.
export const FALLBACK_PROVIDER = 'anthropic-api';

export const vendorLabel = (vendor: string): string => VENDOR_LABELS[vendor] || vendor;
export const accessModeLabel = (mode: string): string => ACCESS_MODE_LABELS[mode] || mode;

const rank = (order: string[], key: string): number => {
    const i = order.indexOf(key);
    return i === -1 ? order.length : i;
};

// Sort providers by vendor (Claude, OpenAI, Gemini, DeepSeek, then others), then access mode.
export const sortProviders = <T extends Pick<AIProviderInfo, 'id' | 'vendor' | 'accessMode'>>(providers: T[]): T[] =>
    [...providers].sort((a, b) =>
        rank(VENDOR_ORDER, a.vendor) - rank(VENDOR_ORDER, b.vendor) ||
        a.vendor.localeCompare(b.vendor) ||
        rank(ACCESS_MODE_ORDER, a.accessMode) - rank(ACCESS_MODE_ORDER, b.accessMode) ||
        a.id.localeCompare(b.id));

// Group sorted providers by vendor, keeping the sort order.
export const groupProvidersByVendor = <T extends Pick<AIProviderInfo, 'id' | 'vendor' | 'accessMode'>>(providers: T[]): { vendor: string; providers: T[] }[] => {
    const groups: { vendor: string; providers: T[] }[] = [];
    for (const p of sortProviders(providers)) {
        const last = groups[groups.length - 1];
        if (last && last.vendor === p.vendor) {
            last.providers.push(p);
        } else {
            groups.push({ vendor: p.vendor, providers: [p] });
        }
    }
    return groups;
};

// Provider registry key of a compound "provider/model" value (ai.model).
export const providerOfModel = (model: string | undefined | null): string => {
    if (!model) return FALLBACK_PROVIDER;
    const i = model.indexOf('/');
    return i > 0 ? model.slice(0, i) : FALLBACK_PROVIDER;
};

// The provider's default model name: the stored ai.providerModels value, else its first suggested model.
export const providerDefaultModel = (
    provider: string,
    providerModels: Record<string, string> | undefined | null,
    models: AIModelOptionLike[],
): string => {
    const stored = providerModels?.[provider];
    if (stored) return stored;
    const prefix = `${provider}/`;
    const first = models.find(m => m.provider === provider);
    if (!first) return '';
    return first.value.startsWith(prefix) ? first.value.slice(prefix.length) : first.value;
};

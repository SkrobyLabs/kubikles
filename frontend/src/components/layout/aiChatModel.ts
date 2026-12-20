// Helpers for the per-chat provider and model picker in the AI Assistant panel.

import {
    type AIProviderInfo,
    FALLBACK_PROVIDER,
    accessModeLabel,
    groupProvidersByVendor,
    vendorLabel,
} from '~/components/shared/config-editor/aiProviderUtils';

export interface AIChatModelOption {
    value: string; // compound "provider/model"
    label: string;
    provider: string;
}

// The model a new chat starts with when ai.model is empty.
export const DEFAULT_CHAT_MODEL = 'anthropic-api/sonnet';

export interface PickerProviderEntry {
    provider: AIProviderInfo;
    models: AIChatModelOption[];
}

export interface PickerSections {
    // Configured providers grouped by vendor (Claude, OpenAI, Gemini, DeepSeek, then others)
    configured: { vendor: string; providers: PickerProviderEntry[] }[];
    notConfigured: AIProviderInfo[];
}

// Split providers into configured (with their models) and not configured.
export const buildPickerSections = (providers: AIProviderInfo[], models: AIChatModelOption[]): PickerSections => {
    const available = providers.filter(p => p.available);
    const configured = groupProvidersByVendor(available).map(group => ({
        vendor: group.vendor,
        providers: group.providers.map(provider => ({
            provider,
            models: models.filter(m => m.provider === provider.id),
        })),
    }));
    const notConfigured = groupProvidersByVendor(providers.filter(p => !p.available)).flatMap(g => g.providers);
    return { configured, notConfigured };
};

// Registry key of the provider that runs the chat model. A bare model name (no "provider/"
// prefix) runs on the backend's active provider, so use that one when it is known.
export const chatProviderId = (model: string, providers: AIProviderInfo[], activeProviderName: string): string => {
    const i = model.indexOf('/');
    if (i > 0) return model.slice(0, i);
    const active = activeProviderName ? providers.find(p => p.name === activeProviderName) : undefined;
    return active?.id || FALLBACK_PROVIDER;
};

// Model name without the provider prefix.
export const modelName = (model: string): string => {
    const i = model.indexOf('/');
    return i > 0 ? model.slice(i + 1) : model;
};

// The compound "provider/model" value of the chat model, resolving a bare model name to its provider.
export const qualifiedChatModel = (model: string, providerId: string): string =>
    model.indexOf('/') > 0 ? model : `${providerId}/${model}`;

// "<Vendor> · <access mode>" of a provider, or its registry key when it is unknown.
export const providerLabel = (providerId: string, providers: AIProviderInfo[]): string => {
    const p = providers.find(x => x.id === providerId);
    if (!p) return providerId;
    if (!p.vendor) return p.name || providerId;
    return `${vendorLabel(p.vendor)} · ${accessModeLabel(p.accessMode)}`;
};

// "<Vendor> · <access mode> / <model label>" of the chat model.
export const chatModelLabel = (
    model: string,
    providerId: string,
    providers: AIProviderInfo[],
    models: AIChatModelOption[],
): string => {
    const qualified = qualifiedChatModel(model, providerId);
    const option = models.find(m => m.value === qualified);
    return `${providerLabel(providerId, providers)} / ${option?.label || modelName(model)}`;
};

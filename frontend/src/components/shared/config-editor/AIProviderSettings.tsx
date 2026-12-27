import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { ChevronDownIcon } from '@heroicons/react/24/outline';
import { GetAIProviders, GetAIModels, SetVertexConfig, SetAIBedrockConfig } from '~/lib/wailsjs-adapter/go/app/App';
import { isModified } from '~/config/configSchema';
import ConfigField from './fields/ConfigField';
import ConfigFieldGroup from './ConfigFieldGroup';
import ApiKeyField from './fields/ApiKeyField';
import ModelSelectField, { type AIModelOption } from './fields/ModelSelectField';
import {
    type AIProviderInfo,
    groupProvidersByVendor,
    providerOfModel,
    providerDefaultModel,
    vendorLabel,
    accessModeLabel,
} from './aiProviderUtils';

interface Props {
    schema: any;
    /** Fields of the ai section (without _meta). Fields and groups with `providers` are shown per provider. */
    sectionSchema: Record<string, any>;
    config: any;
    onFieldChange: (path: string, value: any) => void;
    /** Provider to select, from openConfigEditor({ section: 'ai', provider }). */
    targetProvider?: string;
    /** Changes on every openConfigEditor call, so a repeated deep link selects its provider again. */
    targetKey?: unknown;
    /** Providers whose fields match the settings search. */
    searchProviders?: string[];
}

// Debounce for the backend sync + status refresh after a Vertex AI or Bedrock field edit.
// The fields save on every keystroke and each status check can do a credential lookup.
const CONFIG_REFRESH_DELAY_MS = 800;

function StatusDot({ available }: { available: boolean }) {
    return (
        <span
            className={`inline-block w-2 h-2 rounded-full flex-shrink-0 ${available ? 'bg-green-500' : 'bg-yellow-500'}`}
            title={available ? 'Configured' : 'Not configured'}
        />
    );
}

function ProviderDropdown({ providers, selected, onSelect }: { providers: AIProviderInfo[]; selected: string; onSelect: (id: string) => void }) {
    const [isOpen, setIsOpen] = useState(false);
    const wrapperRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        function handleClickOutside(event: MouseEvent) {
            if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        }
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const groups = useMemo(() => groupProvidersByVendor(providers), [providers]);
    const current = providers.find(p => p.id === selected);

    return (
        <div className="relative inline-block" ref={wrapperRef}>
            <button
                onClick={() => setIsOpen(!isOpen)}
                className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm bg-surface border border-border rounded text-text hover:border-primary focus:outline-none focus:border-primary min-w-[260px]"
            >
                <span className="flex items-center gap-2 truncate">
                    {current && <StatusDot available={current.available} />}
                    {current ? `${vendorLabel(current.vendor)} · ${accessModeLabel(current.accessMode)}` : (selected || 'Select provider')}
                </span>
                <ChevronDownIcon className={`h-4 w-4 text-gray-400 transition-transform flex-shrink-0 ${isOpen ? 'rotate-180' : ''}`} />
            </button>
            {isOpen && (
                <div className="absolute left-0 z-50 mt-1 min-w-full bg-surface border border-border rounded shadow-lg py-1 max-h-[360px] overflow-y-auto">
                    {groups.map(group => (
                        <div key={group.vendor}>
                            <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                                {vendorLabel(group.vendor)}
                            </div>
                            {group.providers.map(p => (
                                <button
                                    key={p.id}
                                    onClick={() => {
                                        onSelect(p.id);
                                        setIsOpen(false);
                                    }}
                                    title={p.status}
                                    className={`w-full flex items-center gap-2 text-left px-3 py-1.5 pl-6 text-sm hover:bg-primary/10 whitespace-nowrap ${
                                        p.id === selected ? 'text-primary font-medium' : 'text-text'
                                    }`}
                                >
                                    <StatusDot available={p.available} />
                                    <span>{accessModeLabel(p.accessMode)}</span>
                                    <span className="text-xs text-text-muted">{p.id}</span>
                                </button>
                            ))}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

export default function AIProviderSettings({ schema, sectionSchema, config, onFieldChange, targetProvider, targetKey, searchProviders = [] }: Props) {
    const [providers, setProviders] = useState<AIProviderInfo[]>([]);
    const [models, setModels] = useState<AIModelOption[]>([]);
    const [loaded, setLoaded] = useState(false);
    const aiModel: string = config?.ai?.model ?? '';
    const providerModels: Record<string, string> = config?.ai?.providerModels ?? {};
    const [selected, setSelected] = useState<string>(() => {
        if (targetProvider) return targetProvider;
        const fromModel = providerOfModel(aiModel);
        return searchProviders.length > 0 && !searchProviders.includes(fromModel) ? searchProviders[0] : fromModel;
    });

    const refreshProviders = useCallback(() => {
        return GetAIProviders()
            .then((result: AIProviderInfo[]) => setProviders(result || []))
            .catch((err: any) => console.error('Failed to load AI providers:', err));
    }, []);

    useEffect(() => {
        Promise.all([
            refreshProviders(),
            GetAIModels().then((result: AIModelOption[]) => setModels(result || [])).catch(() => {}),
        ]).finally(() => setLoaded(true));
    }, [refreshProviders]);

    // Deep link: select the requested provider (again on every openConfigEditor call)
    useEffect(() => {
        if (targetProvider) setSelected(targetProvider);
    }, [targetProvider, targetKey]);

    // Search: show a provider whose fields match when the selected one has none
    const searchKey = searchProviders.join(',');
    useEffect(() => {
        if (searchProviders.length > 0 && !searchProviders.includes(selected)) {
            setSelected(searchProviders[0]);
        }
    }, [searchKey]);

    // An unknown provider (for example a custom ai.model prefix) falls back to the first listed one
    useEffect(() => {
        if (loaded && providers.length > 0 && !providers.some(p => p.id === selected)) {
            setSelected(groupProvidersByVendor(providers)[0].providers[0].id);
        }
    }, [loaded, providers, selected]);

    // After a Vertex AI or Amazon Bedrock change, apply it to the backend and refresh the status.
    // The panel syncs the values itself so the refresh never races the app-wide sync effects.
    const vertexProject: string = config?.ai?.vertex?.project ?? '';
    const vertexRegion: string = config?.ai?.vertex?.region ?? '';
    const bedrockRegion: string = config?.ai?.bedrock?.region ?? '';
    const bedrockProfile: string = config?.ai?.bedrock?.profile ?? '';
    const configInitRef = useRef(true);
    useEffect(() => {
        if (configInitRef.current) {
            configInitRef.current = false;
            return;
        }
        let cancelled = false;
        const timer = setTimeout(() => {
            Promise.all([
                SetVertexConfig(vertexProject, vertexRegion),
                SetAIBedrockConfig(bedrockRegion, bedrockProfile),
            ])
                .catch((err: any) => console.error('Failed to apply AI provider settings:', err))
                .then(() => { if (!cancelled) refreshProviders(); });
        }, CONFIG_REFRESH_DELAY_MS);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [vertexProject, vertexRegion, bedrockRegion, bedrockProfile, refreshProviders]);

    const provider = providers.find(p => p.id === selected);
    const defaultModel = providerDefaultModel(selected, providerModels, models);
    const compoundDefault = defaultModel ? `${selected}/${defaultModel}` : '';
    const isChatDefault = compoundDefault !== '' && compoundDefault === aiModel;

    const setProviderModel = (model: string) => {
        onFieldChange('ai.providerModels', { ...providerModels, [selected]: model });
    };

    // Configuration fields and groups of the selected provider only
    const providerFields = Object.entries(sectionSchema).filter(([key, fieldSchema]: [string, any]) =>
        key !== '_meta' && (fieldSchema.providers || fieldSchema._meta?.providers || []).includes(selected));

    return (
        <div className="py-2 space-y-3">
            <div>
                <div className="text-sm font-medium text-text mb-1">{schema.label}</div>
                {schema.description && (
                    <p className="text-xs text-text-muted mb-2">{schema.description}</p>
                )}
                <ProviderDropdown providers={providers} selected={selected} onSelect={setSelected} />
            </div>

            <div className="border border-border rounded-lg p-4 space-y-3" data-testid="ai-provider-panel">
                <div>
                    <h4 className="text-sm font-semibold text-text">
                        {provider ? `${vendorLabel(provider.vendor)} · ${accessModeLabel(provider.accessMode)}` : selected}
                    </h4>
                    {provider && (
                        <div className="mt-1 flex items-start gap-2 text-xs">
                            <span className="flex items-center gap-1.5 flex-shrink-0">
                                <StatusDot available={provider.available} />
                                <span className={`font-medium ${provider.available ? 'text-green-500' : 'text-yellow-500'}`}>
                                    {provider.available ? 'Configured' : 'Not configured'}
                                </span>
                            </span>
                            {provider.status && <span className="text-text-muted">{provider.status}</span>}
                        </div>
                    )}
                </div>

                {providerFields.map(([key, fieldSchema]: [string, any]) => {
                    if (fieldSchema._meta?.isNested) {
                        return (
                            <ConfigFieldGroup
                                key={key}
                                title={fieldSchema._meta.label || key}
                                fields={fieldSchema}
                                basePath={`ai.${key}`}
                                config={config}
                                onFieldChange={onFieldChange}
                            />
                        );
                    }
                    if (fieldSchema.type === 'apiKey') {
                        return (
                            <ApiKeyField
                                key={key}
                                vendor={fieldSchema.vendor}
                                label={fieldSchema.label}
                                description={fieldSchema.description}
                                placeholder={fieldSchema.placeholder}
                                onStatusChange={refreshProviders}
                            />
                        );
                    }
                    const path = `ai.${key}`;
                    const value = config?.ai?.[key] ?? fieldSchema.default;
                    return (
                        <ConfigField
                            key={key}
                            schema={fieldSchema}
                            value={value}
                            onChange={(val: any) => onFieldChange(path, val)}
                            isModified={isModified(fieldSchema, value)}
                            asyncValue={undefined}
                            onAction={() => {}}
                        />
                    );
                })}

                {provider?.cliArgs?.length ? (
                    <details className="text-xs text-text-muted">
                        <summary className="cursor-pointer hover:text-text">Managed CLI flags</summary>
                        <p className="my-2">Kubikles sets these arguments for each message. Placeholders depend on the model, context and enabled tools. The option above applies separately.</p>
                        <code className="block whitespace-pre-wrap break-all rounded bg-background p-2 text-text">
                            {provider.cliArgs.map(arg => arg === '' ? '""' : arg).join(' ')}
                        </code>
                    </details>
                ) : null}

                <ModelSelectField
                    label="Default model for this provider"
                    description="Model used when this provider is chosen"
                    value={defaultModel}
                    onChange={setProviderModel}
                    isModified={Boolean(providerModels[selected])}
                    provider={selected}
                    models={models}
                />

                <div className="flex items-center gap-3">
                    <button
                        onClick={() => onFieldChange('ai.model', compoundDefault)}
                        disabled={!compoundDefault || isChatDefault}
                        className="px-3 py-1.5 text-xs font-medium bg-primary text-white rounded hover:bg-primary/80 disabled:opacity-40 disabled:cursor-default"
                    >
                        Use as default for new chats
                    </button>
                    {isChatDefault && (
                        <span className="text-xs text-text-muted">This is the default for new chats</span>
                    )}
                </div>
            </div>
        </div>
    );
}

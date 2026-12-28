import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckIcon, ChevronUpIcon } from '@heroicons/react/24/outline';
import { useAnchoredPopup } from '~/components/shared/useAnchoredPopup';
import ProviderStatusDot from '~/components/shared/ProviderStatusDot';
import type { AIProviderInfo } from '~/components/shared/config-editor/aiProviderUtils';
import { type AIChatModelOption, buildPickerSections, chatModelLabel, providerLabel, qualifiedChatModel } from './aiChatModel';

interface Props {
    /** Model of the current chat (compound "provider/model", or a bare model name). */
    model: string;
    /** Registry key of the provider that runs the chat model. */
    providerId: string;
    providers: AIProviderInfo[];
    models: AIChatModelOption[];
    disabled?: boolean;
    onSelectModel: (model: string) => void;
    onSetUpProvider: (providerId: string) => void;
}

// Compact button above the chat input; its menu opens upward.
export default function AIModelPicker({ model, providerId, providers, models, disabled, onSelectModel, onSetUpProvider }: Props) {
    const [open, setOpen] = useState(false);
    const wrapperRef = useRef<HTMLDivElement | null>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const popup = useRef<HTMLDivElement>(null);
    useAnchoredPopup(open, trigger, popup, { preferAbove: true, maxHeight: 320, matchWidth: 288 });

    // Close when a response starts streaming
    useEffect(() => {
        if (disabled) setOpen(false);
    }, [disabled]);

    useEffect(() => {
        if (!open) return;
        const handleClickOutside = (e: MouseEvent) => {
            if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setOpen(false);
        };
        const handleKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setOpen(false);
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKey);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKey);
        };
    }, [open]);

    const sections = useMemo(() => buildPickerSections(providers, models), [providers, models]);
    const current = qualifiedChatModel(model, providerId);
    const currentProvider = providers.find(p => p.id === providerId);
    const label = chatModelLabel(model, providerId, providers, models);

    return (
        <div className="relative min-w-0" ref={wrapperRef}>
            <button
                type="button"
                ref={trigger} onClick={() => setOpen(prev => !prev)}
                disabled={disabled}
                className={`flex items-center gap-1 max-w-full px-1.5 py-0.5 rounded border text-[11px] text-gray-300 hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed ${open ? 'border-primary' : 'border-border'}`}
                title="Provider and model of this chat"
                aria-haspopup="listbox"
                aria-expanded={open}
            >
                {currentProvider && <ProviderStatusDot available={currentProvider.available} />}
                <span className="truncate">{label}</span>
                <ChevronUpIcon className="h-3 w-3 shrink-0" />
            </button>
            {open && (
                <div
                    ref={popup} className="fixed overflow-auto overscroll-contain bg-surface border border-border rounded-lg shadow-lg z-50 py-1"
                    role="listbox"
                >
                    {sections.configured.length === 0 && (
                        <div className="px-3 py-2 text-xs text-gray-500">No configured providers</div>
                    )}
                    {sections.configured.map(group => group.providers.map(({ provider, models: providerModels }) => (
                        <div key={provider.id} className="py-1">
                            <div className="flex items-center gap-2 px-3 py-0.5 text-[10px] uppercase tracking-wide text-gray-500">
                                <ProviderStatusDot available={provider.available} />
                                {providerLabel(provider.id, providers)}
                            </div>
                            {providerModels.length === 0 && (
                                <div className="px-3 py-1 pl-7 text-xs text-gray-500">No models</div>
                            )}
                            {providerModels.map(m => {
                                const selected = m.value === current;
                                return (
                                    <button
                                        key={m.value}
                                        type="button"
                                        role="option"
                                        aria-selected={selected}
                                        onClick={() => {
                                            onSelectModel(m.value);
                                            setOpen(false);
                                        }}
                                        className={`w-full flex items-center gap-1.5 px-3 py-1 text-left text-xs hover:bg-white/5 ${selected ? 'text-primary' : 'text-text'}`}
                                    >
                                        <span className="w-3 shrink-0">{selected && <CheckIcon className="h-3 w-3" />}</span>
                                        <span className="truncate">{m.label || m.value}</span>
                                    </button>
                                );
                            })}
                        </div>
                    )))}
                    {sections.notConfigured.length > 0 && (
                        <div className="border-t border-border mt-1 pt-1">
                            <div className="px-3 py-0.5 text-[10px] uppercase tracking-wide text-gray-500">Not configured</div>
                            {sections.notConfigured.map(p => (
                                <button
                                    key={p.id}
                                    type="button"
                                    onClick={() => {
                                        setOpen(false);
                                        onSetUpProvider(p.id);
                                    }}
                                    className="w-full flex items-center justify-between gap-2 px-3 py-1 pl-7 text-left text-xs text-gray-400 hover:bg-white/5"
                                    title={p.status}
                                >
                                    <ProviderStatusDot available={p.available} />
                                    <span className="truncate mr-auto">{providerLabel(p.id, providers)}</span>
                                    <span className="text-primary shrink-0">Set up →</span>
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

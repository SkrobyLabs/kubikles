import { useState } from 'react';

export interface AIModelOption {
    value: string;
    label: string;
    provider: string;
    providerLabel: string;
    available: boolean;
}

interface Props {
    label: string;
    value: string;
    onChange: (value: string) => void;
    provider: string;
    models: AIModelOption[];
    isModified: boolean;
}

export default function ModelSelectField({ label, value, onChange, provider, models, isModified }: Props) {
    const [custom, edit] = useState<string | null>(null);
    const choices = models.filter(m => m.provider === provider).map(model => ({
        ...model, value: model.value.startsWith(provider + '/') ? model.value.slice(provider.length + 1) : model.value,
    }));
    const listed = choices.some(m => m.value === value);
    const useCustom = () => {
        if (!custom?.trim()) return;
        const raw = custom.trim();
        const id = raw.startsWith(provider + '/') ? raw.slice(provider.length + 1) : raw;
        if (!id) return;
        onChange(id);
        edit(null);
    };
    return <div className="provider-model" data-setting="ai.providerModels">
        <div className="inspection-line">
            <strong>{label}</strong>
            {isModified && <button className="inspection-link" onClick={() => { onChange(''); edit(null); }}>Reset model</button>}
        </div>
        <div className="inspection-line">
            <select className="workspace-control" aria-label={label} value={value} disabled={!value && !choices.length}
                onChange={e => { edit(null); onChange(e.target.value); }}>
                {!listed && <option value={value}>{value ? value + ' · custom' : 'Choose a model'}</option>}
                {choices.map(model => <option key={model.value} value={model.value}>
                    {model.label}{model.available === false ? ' · unavailable' : ''}
                </option>)}
            </select>
            {custom === null && <button className="inspection-link" onClick={() => edit(value)}>Custom model</button>}
        </div>
        {custom !== null && <div className="inspection-line" data-escape-scope>
            <input className="workspace-filter" autoFocus aria-label="Custom model identifier" autoComplete="off"
                spellCheck={false} value={custom} onChange={e => edit(e.target.value)}
                onKeyDown={e => {
                    if (e.key === 'Enter') useCustom();
                    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); edit(null); }
                }}/>
            <button className="inspection-link" onClick={() => edit(null)}>Cancel</button>
            <button className="workspace-control" disabled={!custom.trim()} onClick={useCustom}>Use identifier</button>
        </div>}
    </div>;
}

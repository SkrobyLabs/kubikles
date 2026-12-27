import { useState, useEffect, useCallback, useRef } from 'react';
import { restrictedTools, toolsForProvider, type ProviderBlocks } from '~/plugins/ai/providerAccess';
import { diagnosticText } from '~/utils/diagnosticText';
import { GetAIProviders, GetAIModels, TestAIProvider, SetVertexConfig, SetAIBedrockConfig } from '~/lib/wailsjs-adapter/go/app/App';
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

function Probe({ provider, id, model, current, apply, sync }: {
    provider?: AIProviderInfo;
    id: string;
    model: string;
    current: boolean;
    apply: () => void;
    sync: () => Promise<void>;
}) {
    const [busy, wait] = useState(false);
    const [result, report] = useState<{ available: boolean; status: string }>();
    const [acknowledged, acknowledge] = useState(false);
    const local = provider?.accessMode === 'cli';
    async function test() {
        wait(true);
        report(undefined);
        acknowledge(false);
        try {
            await sync();
            const response = await TestAIProvider(id, model);
            if (!response || response.provider !== id) throw Error();
            report(response);
        } catch { report({ available: false, status: 'Provider check unavailable. Retry after checking the desktop connection.' }); }
        finally { wait(false); }
    }
    return <div className="provider-probe">
        <p>{local ? 'Runs the local CLI with --version. Login stays with the CLI.' :
            provider?.accessMode === 'vertex' ? 'Reads the selected project location using Google Cloud credentials.' :
            'Requests the current model catalog using this provider’s credentials.'} No message or cluster data is sent.</p>
        <div className="inspection-line">
            <button className="workspace-control" disabled={busy || !provider} onClick={test}>
                {busy ? 'Testing…' : local ? 'Test CLI' : 'Test connection'}
            </button>
            {!current && <button className="workspace-control primary" disabled={!model || busy || (!result?.available && !acknowledged)}
                onClick={apply}>Use as default for new chats</button>}
            {current && <span>Default for new chats</span>}
        </div>
        {result && <p role="status" className={result.available ? 'inspection-good' : 'inspection-warning'}>
            {diagnosticText(result.status)}
        </p>}
        {result && !result.available && provider?.available && !current && <label>
            <input type="checkbox" checked={acknowledged} onChange={e => acknowledge(e.target.checked)}/>
            I understand the check failed and want to use this selection anyway.
        </label>}
    </div>;
}

function ProviderAccess({ id, allowed, blocks, labels, update }: {
    id: string;
    allowed: string[];
    blocks?: ProviderBlocks;
    labels: { value: string; label: string }[];
    update: (next: ProviderBlocks) => void;
}) {
    const enabled = toolsForProvider(allowed, blocks, id);
    const excluded = restrictedTools(blocks, id);
    const limit = (next: string[]) => {
        const result = { ...blocks };
        if (next.length) result[id] = next;
        else delete result[id];
        update(result);
    };
    return <aside data-setting="ai.providerBlockedTools" className="provider-access">
        <h4>Data and tools · {enabled.length} of {allowed.length}</h4>
        <p>Restrict this provider’s access to desktop grants. The message preview still includes the context you choose to send.</p>
        {allowed.map(name => <label key={name}>
            <input type="checkbox" aria-label={'Allow ' + name + ' for ' + id} checked={enabled.includes(name)}
                onChange={e => limit(e.target.checked ? excluded.filter(t => t.replace(/^mcp__kubikles__/, '') !== name.replace(/^mcp__kubikles__/, '')) : [...excluded, name])}/>
            <span>{labels.find(entry => entry.value === name)?.label ?? name}</span>
        </label>)}
        {!enabled.length && <p>No tools enabled for this provider.</p>}
        {excluded.length > 0 && <button className="inspection-link" onClick={() => limit([])}>Inherit desktop grants</button>}
        <p>Manage desktop tools, external MCP names and command prefixes below. Provider support varies.</p>
    </aside>;
}

export default function AIProviderSettings({ schema, sectionSchema, config, onFieldChange, targetProvider, targetKey, searchProviders = [] }: Props) {
    const [providers, setProviders] = useState<AIProviderInfo[]>([]);
    const [models, setModels] = useState<AIModelOption[]>([]);
    const [notice, warn] = useState('');
    const [loading, pending] = useState(true);
    const [revision, renew] = useState(0);
    const ai = config.ai ?? {};
    const aiModel: string = ai.model ?? '';
    const providerModels: Record<string, string> = ai.providerModels ?? {};
    const [selected, select] = useState(() => targetProvider || searchProviders[0] || providerOfModel(aiModel));
    const request = useRef(0);

    const refresh = useCallback(() => {
        const seq = ++request.current;
        pending(true);
        warn('');
        void GetAIProviders().then((results: AIProviderInfo[]) => {
            if (seq === request.current) setProviders(results ?? []);
        }).catch(() => { if (seq === request.current) warn('Unable to read provider status.'); })
            .finally(() => { if (seq === request.current) pending(false); });
        void GetAIModels().then((results: AIModelOption[]) => {
            if (seq === request.current) setModels(results ?? []);
        }).catch(() => { if (seq === request.current) warn('Unable to load models. Enter an identifier or retry.'); });
    }, []);
    useEffect(() => { refresh(); return () => { request.current++; }; }, [refresh]);
    useEffect(() => { if (targetProvider) select(targetProvider); }, [targetProvider, targetKey]);
    useEffect(() => {
        if (searchProviders.length && !searchProviders.includes(selected)) select(searchProviders[0]);
    }, [searchProviders.join(',')]);
    const provider = providers.find(p => p.id === selected);
    useEffect(() => {
        if (providers.length && !provider) select(groupProvidersByVendor(providers)[0].providers[0].id);
    }, [provider, providers]);

    const project = ai.vertex?.project ?? '';
    const vertexRegion = ai.vertex?.region ?? '';
    const bedrockRegion = ai.bedrock?.region ?? '';
    const profile = ai.bedrock?.profile ?? '';
    const sync = useCallback(async () => {
        await Promise.all([SetVertexConfig(project, vertexRegion), SetAIBedrockConfig(bedrockRegion, profile)]);
    }, [project, vertexRegion, bedrockRegion, profile]);
    const initial = useRef(sync);
    useEffect(() => {
        if (sync === initial.current) return;
        let active = true;
        const timer = setTimeout(() => {
            sync().then(() => { if (active) refresh(); }).catch(() => {
                if (active) warn('Unable to apply the cloud settings. Check the desktop connection.');
            });
        }, CONFIG_REFRESH_DELAY_MS);
        return () => { active = false; clearTimeout(timer); };
    }, [sync, refresh]);

    const preferred = providerDefaultModel(selected, providerModels, models);
    const qualified = preferred ? selected + '/' + preferred : '';
    const setPreferred = (model: string) => {
        const next = { ...providerModels };
        if (model) next[selected] = model;
        else delete next[selected];
        onFieldChange('ai.providerModels', next);
    };
    const key = JSON.stringify([selected, preferred, revision, project, vertexRegion, bedrockRegion, profile]);
    const fields = Object.entries(sectionSchema).filter(([name, field]: [string, any]) =>
        name !== '_meta' && (field.providers || field._meta?.providers || []).includes(selected));

    return <section className="provider-panel" data-testid="ai-provider-panel">
        <div className="inspection-line" data-setting="ai.model">
            <strong>Default model for new chats</strong>
            <code>{aiModel || 'Automatic'}</code>
            {aiModel && selected !== providerOfModel(aiModel) && <button className="inspection-link"
                onClick={() => select(providerOfModel(aiModel))}>Show default provider</button>}
        </div>
        <div className="provider-select">
            <label>{schema.label}
                <select aria-label="AI provider" value={selected} className="workspace-control" onChange={e => select(e.target.value)}>
                    {!providers.length && <option value={selected}>{loading ? 'Checking providers…' : 'No providers available'}</option>}
                    {groupProvidersByVendor(providers).map(group => <optgroup key={group.vendor} label={vendorLabel(group.vendor)}>
                        {group.providers.map(item => <option key={item.id} value={item.id}>
                            {vendorLabel(item.vendor)} · {accessModeLabel(item.accessMode)} · {item.available ? 'Configured' : 'Setup needed'}
                        </option>)}
                    </optgroup>)}
                </select>
            </label>
            <button className="inspection-link" disabled={loading} onClick={() => { renew(n => n + 1); refresh(); }}>Refresh status</button>
        </div>
        {notice && <p role="alert">{notice}</p>}
        <div className="provider-columns">
            <div>
                {provider && <div className="provider-identity">
                    <strong>{provider.name}</strong>
                    <span className={provider.available ? 'inspection-good' : 'inspection-warning'}>
                        {provider.available ? 'Configured' : 'Setup needed'}</span>
                    <code>{diagnosticText(provider.endpoint || provider.name)}</code>
                    <p>{diagnosticText(provider.status || '')}</p>
                </div>}
                {fields.map(([name, field]: [string, any]) => {
                    const path = 'ai.' + name;
                    if (field._meta?.isNested) return <ConfigFieldGroup key={name} title={field._meta.label || name}
                        fields={field} basePath={path} config={config} onFieldChange={onFieldChange}/>;
                    if (field.type === 'apiKey') return <ApiKeyField key={name} vendor={field.vendor} label={field.label}
                        description={field.description} placeholder={field.placeholder}
                        onStatusChange={() => { renew(n => n + 1); refresh(); }}/>;
                    const value = ai[name] ?? field.default;
                    return <ConfigField key={name} path={path} schema={field} value={value}
                        onChange={next => onFieldChange(path, next)} isModified={isModified(field, value)}/>;
                })}
                {!!provider?.cliArgs?.length && <details>
                    <summary>Managed CLI flags</summary>
                    <p>Kubikles supplies these arguments for each message. The values depend on the context, tools and model.</p>
                    <code>{provider.cliArgs.map(arg => arg || '""').join(' ')}</code>
                </details>}
                <ModelSelectField key={selected} label="Default model for this provider" value={preferred}
                    onChange={setPreferred} isModified={!!providerModels[selected]} provider={selected} models={models}/>
                <Probe key={key} provider={provider} id={selected} model={preferred} current={qualified !== '' && qualified === aiModel}
                    sync={sync} apply={() => onFieldChange('ai.model', qualified)}/>
            </div>
            <ProviderAccess id={selected} allowed={ai.allowedTools ?? []} blocks={ai.providerBlockedTools}
                labels={sectionSchema.allowedTools?.options ?? []} update={next => onFieldChange('ai.providerBlockedTools', next)}/>
        </div>
        <h4>Desktop settings for all providers</h4>
    </section>;
}

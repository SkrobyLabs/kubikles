import ConfigSection from '~/components/shared/config-editor/ConfigSection';
import AIProviderSettings from '~/components/shared/config-editor/AIProviderSettings';
import type { SettingsProps } from '../runtime';
import { aiSchema, getFieldProviders } from './config';

const { _meta, ...fields } = aiSchema;
const commonFields = Object.fromEntries(Object.entries(aiSchema).filter(([key, field]) =>
    key !== 'model' && key !== 'provider' && !field.providers && !field._meta?.providers));

export default function AISettings(props: SettingsProps) {
    const { config, searchResults, onFieldChange, editorTarget, focusPath } = props;
    const matches = searchResults?.ai ?? [];
    const showAll = !searchResults || matches.includes('*');
    const providers = Array.from(new Set(matches.flatMap(getFieldProviders)));
    const focus = focusPath?.startsWith('ai.') ? getFieldProviders(focusPath.slice(3))[0] : undefined;
    const showProvider = showAll || matches.some(key => key === 'model' || key.startsWith('provider')) || providers.length > 0;
    return <ConfigSection section="ai" sectionSchema={commonFields} {...props}>
        {showProvider && <AIProviderSettings schema={fields.provider} sectionSchema={fields}
            config={config} onFieldChange={onFieldChange} targetProvider={focus || editorTarget?.provider}
            targetKey={editorTarget} searchProviders={providers}/>}
    </ConfigSection>;
}

import ConfigSection from '~/components/shared/config-editor/ConfigSection';
import AIProviderSettings from '~/components/shared/config-editor/AIProviderSettings';
import ModelSelectField from '~/components/shared/config-editor/fields/ModelSelectField';
import { isModified } from '~/config/configSchema';
import type { SettingsProps } from '../runtime';
import { aiSchema, getFieldProviders } from './config';

const { _meta, ...fields } = aiSchema;
const commonFields = Object.fromEntries(Object.entries(aiSchema).filter(([key, field]) =>
    key !== 'model' && key !== 'provider' && !field.providers && !field._meta?.providers));

export default function AISettings(props: SettingsProps) {
    const { config, searchResults, onFieldChange, editorTarget } = props;
    const matches = searchResults?.ai ?? [];
    const showAll = !searchResults || matches.includes('*');
    const providers = Array.from(new Set(matches.flatMap(getFieldProviders)));
    const model = config.ai?.model;
    return (
        <ConfigSection section="ai" sectionSchema={commonFields} {...props}>
            {(showAll || matches.includes('model')) && (
                <ModelSelectField
                    label={fields.model.label}
                    description={fields.model.description}
                    value={model}
                    isModified={isModified(fields.model, model)}
                    onChange={value => onFieldChange('ai.model', value)}
                />
            )}
            {(showAll || matches.includes('provider') || providers.length > 0) && (
                <AIProviderSettings
                    schema={fields.provider}
                    sectionSchema={fields}
                    config={config}
                    onFieldChange={onFieldChange}
                    targetProvider={editorTarget?.provider}
                    targetKey={editorTarget}
                    searchProviders={providers}
                />
            )}
        </ConfigSection>
    );
}

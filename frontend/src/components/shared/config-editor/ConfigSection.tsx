import React, { useEffect, useState } from 'react';
import ConfigField from './fields/ConfigField';
import ConfigFieldGroup from './ConfigFieldGroup';
import { configSchema, isModified } from '~/config/configSchema';
import type { SettingsProps } from '~/plugins/runtime';
import { GetCrashLogPath, OpenCrashLogDir, GetIssueRulesDir, OpenIssueRulesDir } from 'wailsjs/go/app/App';
import type { Settings } from './preferences';

const sources: Record<string, () => Promise<string>> = { crashLogPath: GetCrashLogPath, issueRulesDir: GetIssueRulesDir };
const actions: Record<string, () => Promise<void>> = { openCrashLogDir: OpenCrashLogDir, openIssueRulesDir: OpenIssueRulesDir };

interface Props extends SettingsProps {
    section: string;
    sectionSchema?: Settings;
    children?: React.ReactNode;
    preview?: React.ReactNode;
}

export default function ConfigSection({ section, config, onFieldChange, searchResults, sectionSchema = configSchema[section], children, preview }: Props) {
    const [locations, setLocations] = useState<Record<string, string | null>>({});
    useEffect(() => {
        let disposed = false;
        for (const [key, schema] of Object.entries(sectionSchema || {})) {
            const read = sources[schema.asyncSource];
            if (!read) continue;
            read().catch(() => null).then(value => {
                if (!disposed) setLocations(prev => ({ ...prev, [key]: value || null }));
            });
        }
        return () => { disposed = true; };
    }, [sectionSchema]);
    if (!sectionSchema) return null;

    const { _meta, ...fields } = sectionSchema;
    const matches = searchResults?.[section];
    const visible = (key: string) => !searchResults || matches?.includes('*') || matches?.includes(key);
    return <section className={`preference-section${preview ? ' with-preview' : ''}`}>
        <div className="preference-section-head">
            <h3>{_meta?.label || section}</h3>
            {_meta?.description && <p>{_meta.description}</p>}
        </div>
        {preview}
        <div className="preference-fields">
            {children}
            {Object.entries(fields).map(([key, schema]) => {
                const path = `${section}.${key}`;
                if (path === 'ui.sidebar') return null;
                if (schema._meta?.isNested) {
                    const nested = Object.fromEntries(Object.entries(schema)
                        .filter(([name]) => name !== '_meta' && visible(`${key}.${name}`)));
                    return Object.keys(nested).length > 0 && <ConfigFieldGroup key={key} title={schema._meta.label || key}
                        basePath={path} fields={nested} config={config} onFieldChange={onFieldChange}/>;
                }
                if (!visible(key)) return null;
                const value = config?.[section]?.[key];
                return <ConfigField key={key} path={path} schema={schema} value={value}
                    onChange={val => onFieldChange(path, val)} isModified={isModified(schema, value)}
                    asyncValue={locations[key]} onAction={action => actions[action]?.()}/>;
            })}
        </div>
    </section>;
}

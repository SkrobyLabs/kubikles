import { isModified } from '~/config/configSchema';
import type { SettingsProps } from '~/plugins/runtime';
import ConfigField from './fields/ConfigField';
import { readSetting, type Settings } from './preferences';

interface Props extends Pick<SettingsProps, 'config' | 'onFieldChange'> {
    title: string;
    fields: Settings;
    basePath: string;
}

export default function ConfigFieldGroup({ title, fields, basePath, config, onFieldChange }: Props) {
    return <section className="preference-group">
        <h4>{title}</h4>
        {Object.entries(fields).map(([key, schema]) => {
            if (key === '_meta' || schema._meta?.isNested) return null;
            const path = `${basePath}.${key}`;
            const value = readSetting(config, path);
            return <ConfigField key={path} path={path} schema={schema} value={value}
                onChange={next => onFieldChange(path, next)} isModified={isModified(schema, value)}/>;
        })}
    </section>;
}

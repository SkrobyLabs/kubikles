import { ArrowUturnLeftIcon } from '@heroicons/react/24/outline';
import BooleanField from './BooleanField';
import NumberField from './NumberField';
import EnumField from './EnumField';
import TextField from './TextField';
import ReadonlyField from './ReadonlyField';
import CheckboxGroupField from './CheckboxGroupField';
import SidebarLayoutEditor from './SidebarLayoutEditor';

interface Props {
    path?: string;
    schema: Record<string, any>;
    value: any;
    onChange: (value: any) => void;
    isModified: boolean;
    asyncValue?: string | null;
    onAction?: (name: string) => unknown;
}

export default function ConfigField({ path, schema, value, onChange, isModified, asyncValue, onAction }: Props) {
    const { type, label, description } = schema;
    if (type === 'hidden' || type === 'apiKey' || type === 'aiProviderPanel') return null;
    const props = { label, value: value ?? schema.default, onChange };
    const reset = isModified && schema.default !== undefined && <button type="button" className="preference-reset"
        aria-label={`Reset ${label}`} title={`Restore ${label}`} onClick={() => onChange(schema.default)}><ArrowUturnLeftIcon/>Reset</button>;

    if (type === 'sidebarLayout') return <div data-setting={path}>
        <SidebarLayoutEditor value={value} onChange={onChange} isModified={isModified}/>
    </div>;
    if (type === 'checkboxGroup') return <div className="preference-choice" data-setting={path}>
        {reset}
        <CheckboxGroupField {...props} description={description} isModified={isModified} options={schema.options}/>
    </div>;
    if (type === 'readonly') return <div data-setting={path}>
        <ReadonlyField label={label} description={description} value={asyncValue}
            showCopy={schema.showCopy} showOpenFolder={schema.showOpenFolder}
            onOpenFolder={schema.action && onAction ? async () => { await onAction(schema.action); } : undefined}/>
    </div>;

    return <div className="preference-row" data-setting={path} data-changed={isModified || undefined}>
        <div>
            <div className="inspection-line">
                <strong>{label}</strong>
                {schema.effect && <span className="text-xs inspection-warning">{schema.effect}</span>}
                {isModified && <span className="preference-modified">Modified</span>}
                {reset}
            </div>
            {description && <p>{description}</p>}
            {schema.subtext && <p>{schema.subtext}</p>}
        </div>
        {type === 'boolean' ? <BooleanField {...props}/> :
            type === 'enum' ? <EnumField {...props} options={schema.options}/> :
            type === 'number' ? <NumberField {...props} min={schema.min} max={schema.max} step={schema.step} unit={schema.unit}/> :
            <TextField {...props} placeholder={schema.placeholder}/>}
    </div>;
}

import { useState } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';

interface Props {
    label: string;
    description: string;
    value?: string[];
    onChange: (items: string[]) => void;
    isModified: boolean;
    options: { label: string; value: string; warn?: boolean }[];
}

export default function CheckboxGroupField({ label, description, value = [], onChange, isModified, options }: Props) {
    const [custom, set] = useState('');
    const known = new Set(options.map(item => item.value));
    const extras = value.filter(item => !known.has(item));
    const commands = options.some(item => item.value === 'kubectl get');
    const remove = (name: string) => onChange(value.filter(item => item !== name));
    const valid = !!custom.trim() && !value.includes(custom.trim()) && !/[\n\r|,]/.test(custom);

    return <fieldset className="provider-grants">
        <legend>{label} · {value.length} {isModified && <small className="preference-modified">Modified</small>}</legend>
        <p>{description}</p>
        <div>{options.map(option => <label key={option.value} data-warn={option.warn || undefined}>
            <input type="checkbox" checked={value.includes(option.value)}
                onChange={e => e.target.checked ? onChange([...value, option.value]) : remove(option.value)}/>
            <span>{option.label}{option.warn && <small>Can run approved commands. Off by default.</small>}</span>
        </label>)}</div>
        {extras.length > 0 && <div className="inspection-line">
            {extras.map(item => <button className="workspace-control" key={item} aria-label={'Remove ' + item}
                onClick={() => remove(item)}>{item}<XMarkIcon/></button>)}
        </div>}
        <form className="inspection-line" onSubmit={e => {
            e.preventDefault();
            if (valid) { onChange([...value, custom.trim()]); set(''); }
        }}>
            <input aria-label={commands ? 'Custom command prefix' : 'External MCP tool'} className="workspace-filter"
                autoComplete="off" spellCheck={false} value={custom} onChange={e => set(e.target.value)}
                placeholder={commands ? 'Command prefix' : 'mcp__external__tool_name'}/>
            <button className="workspace-control" disabled={!valid}>{commands ? 'Add prefix' : 'Add tool'}</button>
        </form>
        {custom && !valid && <p>Enter one new {commands ? 'prefix' : 'tool'} without commas or pipes.</p>}
    </fieldset>;
}

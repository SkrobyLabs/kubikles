interface Props {
    label: string;
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
}
export default function TextField({ label, value, onChange, placeholder }: Props) {
    return <input className="workspace-filter" type="text" aria-label={label} value={value ?? ''}
        autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck="false" placeholder={placeholder}
        onChange={event => onChange(event.target.value)}/>;
}

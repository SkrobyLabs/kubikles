interface Props {
    label: string;
    value: string;
    onChange: (value: string) => void;
    options?: { label: string; value: string }[];
}
export default function EnumField({ label, value, onChange, options = [] }: Props) {
    return <select className="workspace-control" aria-label={label} value={value ?? ''}
        disabled={!options.length} onChange={e => onChange(e.target.value)}>
        {!options.some(o => o.value === value) && <option disabled value={value ?? ''}>{value || 'Unavailable'}</option>}
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>;
}

interface Props {
    label: string;
    value: boolean;
    onChange: (value: boolean) => void;
}

export default function BooleanField({ label, value, onChange }: Props) {
    return <button type="button" className="preference-switch" role="switch" aria-checked={!!value}
        aria-label={label} onClick={() => onChange(!value)}><span/></button>;
}

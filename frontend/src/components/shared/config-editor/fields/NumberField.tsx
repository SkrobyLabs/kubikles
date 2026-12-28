import { useState } from 'react';
import { ChevronDownIcon, ChevronUpIcon } from '@heroicons/react/24/outline';

interface Props {
    label: string;
    value: number;
    onChange: (value: number) => void;
    min?: number;
    max?: number;
    step?: number;
    unit?: string;
}

export default function NumberField({ label, value, onChange, min = 0, max = Number.MAX_SAFE_INTEGER, step = 1, unit }: Props) {
    // Allow an incomplete number while typing. Clamping on every keystroke
    // would turn the first digit of a long duration into the lower bound.
    const [draft, setDraft] = useState<string | null>(null);
    const valid = (n: number) => Number.isFinite(n) && n >= min && n <= max && (step < 1 || Number.isInteger(n));
    const bounded = (n: number) => Math.min(max, Math.max(min, Math.round(n / step) * step));
    const adjust = (n: number) => Math.round(Math.min(max, Math.max(min, n)) * 1000) / 1000;
    const move = (amount: number) => {
        setDraft(null);
        onChange(adjust(value + amount));
    };
    const commit = () => {
        if (draft !== null && draft !== '' && Number.isFinite(Number(draft))) {
            const n = Number(draft);
            const next = valid(n) && step >= 1 ? n : adjust(bounded(n));
            if (next !== value) onChange(next);
        }
        setDraft(null);
    };
    return <div className="preference-number">
        <input className="workspace-filter" type="number" aria-label={label} value={draft ?? value}
            min={min} max={max} step={step} onChange={e => {
                const n = e.target.valueAsNumber;
                setDraft(e.target.value);
                if (valid(n) && (step >= 1 || Math.abs(n - bounded(n)) < 0.00001)) onChange(n);
            }} onBlur={commit} onKeyDown={e => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    move(e.key === 'ArrowUp' ? step : -step);
                }
            }}/>
        <span>
            <button type="button" aria-label={`Increase ${label}`} disabled={value >= max} onClick={() => move(step)}><ChevronUpIcon/></button>
            <button type="button" aria-label={`Decrease ${label}`} disabled={value <= min} onClick={() => move(-step)}><ChevronDownIcon/></button>
        </span>
        {unit && <small>{unit}</small>}
    </div>;
}

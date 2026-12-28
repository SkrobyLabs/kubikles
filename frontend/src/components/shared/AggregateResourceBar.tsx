import { memo, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ResourceMeterModeContext } from '~/config/resourceMeter';
import { formatMeterValue } from '~/utils/formatting';
import { MetricSourceContext } from './metrics/MetricSourceContext';
import MeterTooltip from './metrics/MeterTooltip';
import './resourceMeter.css';

export const OVERCOMMIT_TOOLTIP = 'Over-committed · Commitments exceed capacity. Check requests and current usage.';

/** Percentages share a scale. The visible number defaults to commitment
 * (based on the larger of usage and request for each pod) when available. */
interface AggregateResourceBarProps {
    usagePercent?: number;
    reservedPercent?: number;
    committedPercent?: number;
    displayPercent?: number;
    type?: string;
    label?: string;
    showPercent?: boolean;
    barClassName?: string;
    usageValue?: number;
    reservedValue?: number;
    committedValue?: number;
    capacityValue?: number;
    capacityLabel?: string;
    formatValue?: (val: number) => string;
}

const valid = (n?: number): n is number => n != null && Number.isFinite(n) && n >= 0;
const fill = (n?: number) => valid(n) ? Math.min(100, n) : 0;
const percent = (n?: number) => valid(n) ? `${Math.round(n)}%` : '—';

const AggregateResourceBar = memo(function AggregateResourceBar({
    usagePercent, reservedPercent, committedPercent, displayPercent,
    type = 'cpu', label = '', showPercent = true, barClassName = 'w-16',
    usageValue, reservedValue, committedValue, capacityValue, capacityLabel = 'Capacity', formatValue,
}: AggregateResourceBarProps) {
    const source = useContext(MetricSourceContext);
    const preference = useContext(ResourceMeterModeContext);
    // Distribution-only charts in the cluster summary already have an absolute usage column.
    const mode = showPercent && (type === 'cpu' || type === 'memory') ? preference : 'bar';
    const compact = mode === 'bar' ? null : formatMeterValue(type === 'cpu' ? 'cpu' : 'memory', usageValue);

    // Each band extends the preceding measurement to its own cumulative endpoint.
    const usage = fill(usagePercent);
    const reserved = fill(reservedPercent);
    const reservedExcess = reserved - usage;
    const committedExcess = fill(committedPercent) - Math.max(usage, reserved);
    // A slight excess can round down to 100%.
    const over = (valid(committedPercent) && committedPercent > 100) ||
        (valid(capacityValue) && capacityValue > 0 && valid(committedValue) && committedValue > capacityValue);

    const showsCommitment = displayPercent == null && valid(committedPercent);
    const visiblePercent = percent(displayPercent ?? committedPercent ?? usagePercent);
    const basis = !showPercent ? '' : mode === 'value' ? 'Usage shown'
        : showsCommitment ? (mode === 'bar-value' ? 'Committed % · Usage below' : 'Committed shown') : 'Usage shown';
    const amount = (n?: number) => {
        if (!valid(n)) return '';
        if (formatValue) return String(formatValue(n));
        return type === 'cpu' || type === 'memory' ? formatMeterValue(type, n, 'detail') : String(n);
    };
    const readings = [{ label: 'Usage', color: 'meter-usage', value: amount(usageValue), share: percent(usagePercent) }];
    if (valid(reservedPercent) || valid(reservedValue)) {
        readings.push({ label: 'Reserved', color: 'meter-request', value: amount(reservedValue), share: percent(reservedPercent) });
    }
    if (valid(committedPercent) || valid(committedValue)) {
        readings.push({ label: 'Committed', color: 'meter-commit', value: amount(committedValue), share: percent(committedPercent) });
    }
    const capacity = amount(capacityValue);
    const denominator = capacity ? `${capacityLabel}: ${capacity}`
        : capacityLabel !== 'Capacity' ? `Share of ${capacityLabel.toLowerCase()}` : '';
    const description = [
        [label, basis].filter(Boolean).join(' · '),
        ...readings.map(row => `${row.label}: ${row.share}${row.value ? ` (${row.value})` : ''}`),
        denominator, over && OVERCOMMIT_TOOLTIP, source,
    ].filter(Boolean).join('\n');

    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const timer = useRef<ReturnType<typeof setTimeout>>();
    const clearTimer = useCallback(() => clearTimeout(timer.current), []);
    useEffect(() => clearTimer, [clearTimer]);
    const dismiss = useCallback(() => {
        clearTimer();
        setAnchor(null);
    }, [clearTimer]);

    return (
        <div className="resource-meter" data-kind={type} data-mode={mode} data-over={over || undefined}
            role="img" aria-label={description} tabIndex={0} data-escape-scope={anchor ? true : undefined}
            onMouseEnter={event => {
                clearTimer();
                const target = event.currentTarget;
                timer.current = setTimeout(() => setAnchor(target), 180);
            }}
            onMouseLeave={event => {
                if (!event.currentTarget.matches(':focus-visible')) dismiss();
            }}
            onFocus={event => {
                clearTimer();
                if (event.currentTarget.matches(':focus-visible')) setAnchor(event.currentTarget);
            }}
            onBlur={dismiss}>
            {mode !== 'value' && (
                <div className={`resource-meter-gauge ${barClassName}`}>
                    <div className="resource-meter-track">
                        <div className="meter-usage" style={{ width: `${usage}%` }} />
                        {reservedExcess > 0 && <div className="meter-request" style={{ width: `${reservedExcess}%` }} />}
                        {committedExcess > 0 && <div className="meter-commit" style={{ width: `${committedExcess}%` }} />}
                    </div>
                    {mode === 'bar-value' && <small>{compact}</small>}
                </div>
            )}
            {showPercent && <span>{mode === 'value' ? compact : visiblePercent}{over && '*'}</span>}
            {anchor && <MeterTooltip anchor={anchor} kind={type} dismiss={dismiss}>
                <div className="meter-heading"><strong>{label}</strong>{basis && <span>{basis}</span>}</div>
                <div className="meter-readings">
                    {readings.map(row => (
                        <div key={row.label}>
                            <span><i className={row.color} />{row.label}</span>
                            <b>{row.value}</b>
                            <span>{row.share}</span>
                        </div>
                    ))}
                </div>
                {over && <p className="meter-warning">{OVERCOMMIT_TOOLTIP}</p>}
                {denominator && <div className="meter-capacity">{capacity
                    ? <>{capacityLabel}<b>{capacity}</b></> : denominator}</div>}
                {source && <div className="meter-source">{source}</div>}
            </MeterTooltip>}
        </div>
    );
});

export default AggregateResourceBar;

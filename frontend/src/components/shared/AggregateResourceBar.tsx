import React, { memo, useContext } from 'react';
import { MetricSourceContext } from './metrics/MetricSourceContext';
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

const AggregateResourceBar = memo(function AggregateResourceBar({
    usagePercent = 0,
    reservedPercent,
    committedPercent,
    displayPercent,
    type = 'cpu',
    label = '',
    showPercent = true,
    barClassName = 'w-16',
    usageValue,
    reservedValue,
    committedValue,
    capacityValue,
    capacityLabel = 'Capacity',
    formatValue
}: AggregateResourceBarProps) {
    // Clamp values
    const usage = Math.max(0, Math.min(100, usagePercent || 0));
    const reserved = reservedPercent != null ? Math.max(0, Math.min(100, reservedPercent)) : null;
    const committed = committedPercent != null ? Math.max(0, committedPercent) : null; // Don't clamp committed to allow >100%

    // Calculate reserved excess (portion of reserved beyond usage)
    const reservedExcess = reserved != null ? Math.max(0, reserved - usage) : 0;

    // Calculate committed excess (portion of committed beyond usage and reserved)
    const baseForCommitted = reserved != null ? Math.max(usage, reserved) : usage;
    const committedExcess = committed != null ? Math.max(0, Math.min(100, committed) - baseForCommitted) : 0;

    // Source percentages are rounded. A small excess can still round to 100%.
    const isOverCommitted = committed != null && (committed > 100 ||
        (capacityValue != null && capacityValue > 0 && committedValue != null && committedValue > capacityValue));

    // Helper to format value if formatValue function is provided
    const fmtVal = (val?: number) => formatValue && val != null ? ` (${formatValue(val)})` : '';

    // Build tooltip lines
    const source = useContext(MetricSourceContext);
    const tooltipLines = [];
    const showsCommitment = displayPercent == null && committed != null;
    if (label) tooltipLines.push(showPercent
        ? `${label} · ${showsCommitment ? 'Committed' : 'Usage'} shown`
        : label);
    tooltipLines.push(`Usage: ${Math.round(usagePercent)}%${fmtVal(usageValue)}`);
    if (reservedPercent != null) tooltipLines.push(`Reserved: ${Math.round(reservedPercent)}%${fmtVal(reservedValue)}`);
    if (committed != null) {
        tooltipLines.push(`Committed: ${Math.round(committed)}%${fmtVal(committedValue)}${isOverCommitted ? ' *' : ''}`);
    }
    if (capacityValue != null && formatValue) {
        tooltipLines.push(`${capacityLabel}: ${formatValue(capacityValue)}`);
    } else if (capacityLabel !== 'Capacity') {
        tooltipLines.push(`Share of ${capacityLabel.toLowerCase()}`);
    }
    if (isOverCommitted) {
        tooltipLines.push('');
        tooltipLines.push(OVERCOMMIT_TOOLTIP);
    }

    if (source) tooltipLines.push(source);
    const tooltip = tooltipLines.join('\n');

    const visiblePercent = Math.round(displayPercent ?? committed ?? usagePercent);

    return (
        <div className="resource-meter flex items-center gap-1.5" data-kind={type} data-over={isOverCommitted || undefined}
            role="img" title={tooltip} aria-label={tooltip}>
            <div className={`resource-meter-track ${barClassName} overflow-hidden relative flex`}>
                <div className="meter-usage h-full shrink-0" style={{ width: `${usage}%` }} />
                {reservedExcess > 0 && (
                    <div className="meter-request h-full shrink-0" style={{ width: `${reservedExcess}%` }} />
                )}
                {committedExcess > 0 && (
                    <div className="meter-commit h-full shrink-0" style={{ width: `${committedExcess}%` }} />
                )}
            </div>
            {showPercent && (
                <span>
                    {visiblePercent}%{isOverCommitted && '*'}
                </span>
            )}
        </div>
    );
});

export default AggregateResourceBar;

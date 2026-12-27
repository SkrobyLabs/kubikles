import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AggregateResourceBar from './AggregateResourceBar';
import { MetricSourceContext } from './metrics/MetricSourceContext';

describe('resource list and topology meters', () => {
    it('labels the displayed basis and preserves the source and raw values for assistive technology', () => {
        const html = renderToStaticMarkup(
            <MetricSourceContext.Provider value="Kubernetes Metrics API">
                <AggregateResourceBar label="CPU" usagePercent={30} reservedPercent={40} committedPercent={85}
                    displayPercent={30} usageValue={300} reservedValue={400} committedValue={850} capacityValue={1000}
                    formatValue={value => `${value}m`} />
            </MetricSourceContext.Provider>,
        );
        expect(html).toContain('aria-label="CPU · Usage shown');
        expect(html).toContain('Usage: 30% (300m)');
        expect(html).toContain('Reserved: 40% (400m)');
        expect(html).toContain('Committed: 85% (850m)');
        expect(html).toContain('Capacity: 1000m');
        expect(html).toContain('Kubernetes Metrics API');
        expect(html).toContain('<span>30%</span>');
        expect(html).toContain('width:10%');
        expect(html).toContain('width:45%');
        expect(html).not.toContain('data-over');
    });

    it('caps the bar but preserves the reported excess and default committed display', () => {
        const html = renderToStaticMarkup(<AggregateResourceBar type="memory" label="Memory"
            usagePercent={40} reservedPercent={119} committedPercent={130} />);
        expect(html).toContain('data-kind="memory"');
        expect(html).toContain('Memory · Committed shown');
        expect(html).toContain('Reserved: 119%');
        expect(html).toContain('<span>130%*</span>');
        expect(html).toContain('width:60%');
        expect(html).not.toContain('meter-commit');
    });

    it('reports a small excess even if percentages round to 100 and keeps node usage visible', () => {
        const html = renderToStaticMarkup(<AggregateResourceBar type="cpu" label="CPU"
            usagePercent={40} displayPercent={40} committedPercent={100} committedValue={1001} capacityValue={1000} />);
        expect(html).toContain('data-over="true"');
        expect(html).toContain('<span>40%*</span>');
        expect(html).toContain('Over-committed');
    });
});

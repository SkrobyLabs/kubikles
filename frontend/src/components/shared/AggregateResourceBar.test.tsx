import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AggregateResourceBar from './AggregateResourceBar';
import { ResourceMeterModeContext } from '~/config/resourceMeter';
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
        expect(html).toContain('tabindex="0"');
        expect(html).not.toContain('title=');
        expect(html).toContain('data-mode="bar-value"');
        expect(html).toContain('<small>300m</small>');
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
        expect(html).toContain('Memory · Committed % · Usage below');
        expect(html).toContain('<small>—</small>');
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

describe('meter appearance', () => {
    const display = (mode: 'bar' | 'value' | 'bar-value', usage?: number) => renderToStaticMarkup(
        <ResourceMeterModeContext.Provider value={mode}>
            <AggregateResourceBar type="memory" label="Memory" usagePercent={20} usageValue={usage}
                committedPercent={62} formatValue={n => n + ' bytes'} />
        </ResourceMeterModeContext.Provider>
    );

    it('shows current usage even where the normal percentage reports commitment', () => {
        const bar = display('bar', 2_540_000_000);
        expect(bar).toContain('Memory · Committed shown');
        expect(bar).toContain('<span>62%</span>');
        expect(bar).not.toContain('<small>');
        const value = display('value', 2_540_000_000);
        expect(value).not.toContain('resource-meter-track');
        expect(value).toContain('<span>2.54GB</span>');
        expect(value).toContain('Memory · Usage shown');
        expect(value).toContain('Committed: 62%');
        const both = display('bar-value', 2_540_000_000);
        expect(both).toContain('resource-meter-track');
        expect(both).toContain('<small>2.54GB</small>');
        expect(both).toContain('<span>62%</span>');
        expect(both).toContain('Committed % · Usage below');
    });

    it('keeps missing and zero readings distinct, including in number-only mode', () => {
        expect(display('value')).toContain('<span>—</span>');
        expect(display('value', 0)).toContain('<span>0B</span>');
    });

    it('keeps the warning on usage if the commitment exceeds capacity', () => {
        const html = renderToStaticMarkup(
            <ResourceMeterModeContext.Provider value="value">
                <AggregateResourceBar type="cpu" usagePercent={25} usageValue={500} committedPercent={101} />
            </ResourceMeterModeContext.Provider>
        );
        expect(html).toContain('<span>500m*</span>');
        expect(html).toContain('Over-committed');
    });
});

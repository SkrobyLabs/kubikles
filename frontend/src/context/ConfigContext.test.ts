import { describe, expect, it, vi } from 'vitest';

vi.mock('wailsjs/go/app/App', () => ({}));
vi.mock('../lib/bulk/transport', () => ({ refreshBulkInfo: vi.fn() }));
vi.mock('../lib/bulk/probe', () => ({ runBulkProbe: vi.fn() }));

import { recoverConfig, migrateConfig, toConfigEditorTarget } from './ConfigContext';

describe('toConfigEditorTarget', () => {
    it('accepts a section and provider deep link', () => {
        expect(toConfigEditorTarget({ section: 'ai', provider: 'gemini-api' })).toEqual({ section: 'ai', provider: 'gemini-api' });
        expect(toConfigEditorTarget({ section: 'ai' })).toEqual({ section: 'ai' });
    });

    it('returns null without an argument so Settings opens the first section', () => {
        expect(toConfigEditorTarget(undefined)).toBeNull();
        expect(toConfigEditorTarget({})).toBeNull();
    });

    it('ignores click events passed by onClick={openConfigEditor}', () => {
        class FakeEvent { section = 'ai'; }
        expect(toConfigEditorTarget(new FakeEvent())).toBeNull();
    });
});

it('keeps a preferred metrics source when migrating the polling interval', () => {
    const original = { metrics: { preferredSource: 'prometheus', pollIntervalMs: 15000 } };
    expect(migrateConfig(original)).toEqual({
        kubernetes: { metricsPollIntervalMs: 15000 },
        metrics: { preferredSource: 'prometheus' },
    });
    expect(original.metrics.pollIntervalMs).toBe(15000);
});

it('drops malformed saved settings without losing healthy preferences or widening tool access', () => {
    expect(recoverConfig({
        ui: { sidebar: { layout: 'bad' }, compactRows: true }, logs: { lineWrap: true, search: null },
        ai: { allowedTools: [12], model: 'sonnet' }, kubernetes: { apiTimeoutMs: 70000 },
    })).toEqual({
        ui: { compactRows: true }, logs: { lineWrap: true },
        ai: { allowedTools: [], model: 'sonnet' }, kubernetes: { apiTimeoutMs: 70000 },
    });
});

it('accepts each meter mode and removes only an invalid display preference', () => {
    for (const resourceMeterMode of ['bar', 'value', 'bar-value']) {
        const input = { ui: { compactRows: true, resourceMeterMode } };
        expect(recoverConfig(input)).toEqual(input);
    }
    expect(recoverConfig({ ui: { compactRows: true, resourceMeterMode: 'invalid' } })).toEqual({ ui: { compactRows: true } });
});

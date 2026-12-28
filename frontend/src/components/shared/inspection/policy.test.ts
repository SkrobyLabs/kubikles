import { expect, it } from 'vitest';
import { amount, leaseTiming, limitVerdict, pairedMetrics, quotaEvent, selectorSummary } from './policy';

it('pairs metrics by full identity while preserving zero and missing readings', () => {
    const metric = (container: string, observed?: number) => ({ type: 'ContainerResource', containerResource: {
        container, name: 'cpu', ...(observed != null ? { current: { averageUtilization: observed } } :
            { target: { type: 'Utilization', averageUtilization: 70 } }),
    } });
    const pairs = pairedMetrics({ spec: { metrics: [metric('a'), metric('b'), metric('c')] },
        status: { currentMetrics: [metric('c', 35), metric('a', 0)] } });
    expect(pairs.map((p: any) => p.current)).toEqual(['0%', null, '35%']);
    expect(pairs[2].ratio).toBe(.5);
    expect(selectorSummary({ matchExpressions: [{ key: 'tier', operator: 'In', values: ['api'] }] })).toBe('tier In (api)');
});

it('keeps lease clock skew separate from a past estimate', () => {
    const lease = { spec: { renewTime: '2026-12-01T00:00:00Z', leaseDurationSeconds: 15 } };
    const clock = Date.parse(lease.spec.renewTime);
    expect(leaseTiming(lease, clock - 1000).skew).toBe(true);
    expect(leaseTiming(lease, clock + 15000).left).toBe(0);
    expect(leaseTiming({}, clock).expiry).toBeUndefined();
});

it('compares quantities in a common unit and matches exact quota names', () => {
    const rule = { min: { memory: '512Mi' }, max: { memory: '1Gi' } };
    expect(limitVerdict(rule, 'memory', '1G')).toBe('Within bounds');
    expect(limitVerdict(rule, 'memory', '1.1G')).toBe('Above maximum');
    expect(limitVerdict(rule, 'memory', '1foo')).toContain('non-negative');
    expect(amount('requests.cpu', 1.5)).toBe('1500m');
    const event = { reason: 'FailedCreate', message: 'pods is forbidden: exceeded quota: payments.v2, requested: cpu=5' };
    expect(quotaEvent(event, 'payments.v2')).toBe(true);
    expect(quotaEvent(event, 'payments')).toBe(false);
    expect(quotaEvent(event, 'paymentsXv2')).toBe(false);
});

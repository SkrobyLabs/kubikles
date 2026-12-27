import { quantity } from './observations';

export function selectorSummary(selector: any, absent = 'No selector', empty = 'All pods in namespace') {
    if (!selector) return absent;
    return [
        ...Object.entries(selector.matchLabels || {}).map(([k, v]) => k + '=' + v),
        ...(selector.matchExpressions || []).map((r: any) =>
            [r.key, r.operator, r.values?.length && '(' + r.values.join(', ') + ')'].filter(Boolean).join(' ')),
    ].join(', ') || empty;
}

function metricSource(m: any) {
    const key = m.type?.replace(/^./, (v: string) => v.toLowerCase());
    return m[key] ?? {};
}

function metricID(m: any) {
    const s = metricSource(m);
    const sel = s.metric?.selector;
    return JSON.stringify([m.type, s.name || s.metric?.name, s.container, s.describedObject?.kind, s.describedObject?.name,
        s.describedObject?.apiVersion, Object.entries(sel?.matchLabels || {}).sort(),
        (sel?.matchExpressions || []).map((r: any) => [r.key, r.operator, [...(r.values ?? [])].sort()]).sort()]);
}

export function pairedMetrics(hpa: any) {
    const observed: any[] = [...(hpa.status?.currentMetrics ?? [])];
    return (hpa.spec?.metrics || []).map((m: any) => {
        const source = metricSource(m);
        const id = metricID(m);
        const index = observed.findIndex(o => metricID(o) === id);
        const reading = index >= 0 ? metricSource(observed.splice(index, 1)[0]).current : undefined;
        const mode = source.target?.type;
        const value = (obj: any) => {
            if (mode === 'Utilization') return obj?.averageUtilization != null ? obj.averageUtilization + '%' : null;
            return (mode === 'AverageValue' ? obj?.averageValue : obj?.value) ?? null;
        };
        const target = value(source.target);
        const current = value(reading);
        const parse = (v: any) => v == null ? null : quantity(String(v).replace(/%$/, ''));
        const q = parse(current), t = parse(target);
        return {
            name: [m.type, source.name || source.metric?.name, source.container, source.describedObject?.name].filter(Boolean).join(' · '),
            selector: selectorSummary(source.metric?.selector, '', ''), current, target, mode,
            ratio: q !== null && t !== null && t > 0 ? q / t : null,
        };
    });
}

export function leaseTiming(lease: any, clock: number) {
    const renewed = Date.parse(lease.spec?.renewTime || '');
    const duration = lease.spec?.leaseDurationSeconds;
    if (!Number.isFinite(renewed)) return { label: 'No renewal reported' };
    const skew = renewed > clock;
    const elapsed = (clock - renewed) / 1000;
    if (!(duration > 0)) return { label: 'Duration unknown', skew, elapsed };
    const expiry = renewed + duration * 1000;
    const left = (expiry - clock) / 1000;
    return { skew, elapsed, expiry, left, label: skew ? 'Possible clock skew' : left <= 0 ? 'Past estimate' : 'Within duration' };
}

export function limitVerdict(rule: any, name: string, raw: string) {
    const value = quantity(raw);
    const min = quantity(rule.min?.[name]), max = quantity(rule.max?.[name]);
    if (value === null || value < 0) return 'Enter a non-negative quantity';
    if (min !== null && value < min) return 'Below minimum';
    if (max !== null && value > max) return 'Above maximum';
    if (min == null && max == null) return 'No min or max specified';
    return 'Within bounds';
}

export function quotaEvent(event: any, name: string) {
    const message: string = event.message || event.note || '';
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\bquota(?:s)?[\\s:'"]+${escaped}(?=[\\s,'":]|$)`, 'i').test(message) &&
        /exceed|forbidden|failed|denied|insufficient|violat/i.test(message + ' ' + event.reason);
}

export function amount(key: string, n?: number | null) {
    if (n == null || !Number.isFinite(n)) return 'Unknown';
    const format = (v: number) => Number(v.toPrecision(5)).toString();
    if (/(memory|storage|hugepages)/i.test(key) && Math.abs(n) >= 1024) {
        const order = Math.min(4, Math.floor(Math.log2(Math.abs(n)) / 10));
        return format(n / 1024 ** order) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][order];
    }
    return /cpu$/i.test(key) ? format(n * 1000) + 'm' : format(n);
}

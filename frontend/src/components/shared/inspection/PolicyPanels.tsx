import React, { useEffect, useState } from 'react';
import { ListEvents, ListPods } from 'wailsjs/go/app/App';
import { useTabActive } from '../log-viewer/TabActiveContext';
import { pairedMetrics, amount, leaseTiming, limitVerdict, quotaEvent, selectorSummary } from './policy';
import { quantity, quotaRows } from './observations';
import { labelsMatch } from './placement';
import { EventEntries } from './EventTrail';
import { PodReferences } from './PodReferences';
import { ObjectLink } from './ObjectLink';
import { Bar, ReadNotice, useRelated } from './related';
import './policy.css';

type Group = { read: () => Promise<any[]> };

export function ScalingMetrics({ hpa, stale }: { hpa: any; stale: boolean }) {
    const { spec = {}, status = {} } = hpa;
    const { minReplicas: min = 1, maxReplicas: max, scaleTargetRef: target } = spec;
    const pairs = pairedMetrics(hpa);
    const position = (n: number) => Math.max(0, Math.min(100, (n - min) / (max - min || 1) * 100)) + '%';
    const [explain, setExplain] = useState('');
    return <section className="inspection-card">
        <div className="inspection-line"><h3>Observed and target</h3>
            {target && !stale && <ObjectLink kind={target.kind} name={target.name} namespace={hpa.metadata?.namespace}>
                {target.kind} / {target.name}</ObjectLink>}
        </div>
        {!pairs.length ? <p className="inspection-message">No metrics configured.</p> :
            <div className="inspection-table"><table aria-label="Scaling metrics">
                <thead><tr><th>Input</th><th>Observed</th><th>Target</th><th>Ratio</th></tr></thead>
                <tbody>{pairs.map((pair: any, i: number) => <tr key={i}>
                    <td className="wrap">{pair.name}<p className="inspection-message">{[pair.mode, pair.selector].filter(Boolean).join(' · ')}</p></td>
                    <td>{pair.current ?? <button className="inspection-link" aria-expanded={explain === pair.name}
                        onClick={() => setExplain(explain === pair.name ? '' : pair.name)}>Unavailable</button>}</td>
                    <td>{pair.target ?? '—'}</td>
                    <td>{pair.ratio == null ? '—' : Math.round(pair.ratio * 100) + '%'} <Bar value={pair.ratio} max={1} label={pair.name} /></td>
                </tr>)}</tbody>
            </table></div>}
        {explain && <div className="inspection-message warning">
            {explain} has no matching current reading. Controller conditions
            {status.conditions?.length ? status.conditions.map((c: any) =>
                <p key={c.type}>{c.type} · {c.status} · {c.reason} · {c.message}</p>) : ' are unavailable.'}
        </div>}
        <div className="inspection-line">
            <h3>Replicas · {min} to {max ?? '—'}</h3>
            <span className="text-xs text-primary">Current {status.currentReplicas ?? '—'}</span>
            <span className="text-xs">Desired {status.desiredReplicas ?? '—'}</span>
        </div>
        {max != null && <div className="policy-range" aria-hidden>
            {status.currentReplicas != null && <i style={{ left: position(status.currentReplicas) }} />}
            {status.desiredReplicas != null && <i className="desired" style={{ left: position(status.desiredReplicas) }} />}
        </div>}
        {status.desiredReplicas != null && status.desiredReplicas === max && <p className="inspection-message warning">Desired count is at the configured maximum.</p>}
        {status.lastScaleTime && <p className="inspection-message">Last scale · {status.lastScaleTime}</p>}
    </section>;
}

export function DisruptionStatus({ pdb, stale }: { pdb: any; stale: boolean }) {
    const { status = {}, spec = {}, metadata: m } = pdb;
    const [show, setShow] = useState(status.disruptionsAllowed === 0);
    const state = useRelated<any[]>('budget/' + m.uid, !stale && show && !!m.namespace && !!spec.selector, () => ListPods('', m.namespace));
    const pods = state.value?.filter(p => p.metadata?.namespace === m.namespace && labelsMatch(p.metadata?.labels, spec.selector));
    const fresh = m.generation && status.observedGeneration && m.generation === status.observedGeneration;
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Allowed disruptions · {status.disruptionsAllowed ?? 'Unknown'}</h3>
            <span className={fresh ? 'inspection-good' : 'inspection-warning'}>{fresh ? 'Current' : status.observedGeneration ? 'Stale' : 'Unreported'}</span>
        </div>
        <p className="inspection-message">Observed generation {status.observedGeneration ?? '—'} · object generation {m.generation ?? '—'}</p>
        {!fresh && <p className="inspection-message warning">Confirm a current observation before relying on the allowance.</p>}
        <div className="inspection-line">
            <h3>Healthy · {status.currentHealthy ?? '—'} / {status.desiredHealthy ?? '—'} required</h3>
            {status.currentHealthy != null && status.desiredHealthy != null &&
                <span className="text-xs">{status.currentHealthy >= status.desiredHealthy ? 'Target met' : 'Below target'}</span>}
        </div>
        <p className="inspection-message">{selectorSummary(spec.selector, 'No selector · no pods selected')}</p>
        {!!spec.selector && !stale && <button className="inspection-link" aria-expanded={show} onClick={() => setShow(!show)}>
            {show ? 'Hide matching pods' : 'Show matching pods'}</button>}
        {show && <><ReadNotice state={state} resource="pods" />{pods && <PodReferences pods={pods}
            extraTitle="Eviction" extra={p => status.disruptedPods?.[p.metadata?.name] || '—'} />}</>}
    </section>;
}

export function QuotaUsage({ quotas, grouped = false }: { quotas: any[]; grouped?: boolean }) {
    const [byPercent, setByPercent] = useState(false);
    const [filter, setFilter] = useState('');
    const all = quotas.flatMap(quotaRows);
    const rooms = all.filter(r => !filter || r.key === filter).sort((a, b) => {
        if (a.key !== b.key) return a.key.localeCompare(b.key);
        const room = (r: typeof a) => (byPercent ? r.fraction : r.remaining) ?? Infinity;
        return room(a) - room(b);
    });
    if (!all.length) return <p className="inspection-message">No hard limits reported.</p>;
    return <section className="inspection-card">
        <div className="inspection-line"><h3>Remaining by resource</h3>
            <select className="workspace-control max-w-full" aria-label="Quota resource" value={filter} onChange={e => setFilter(e.target.value)}>
                <option value="">All resources</option>
                {[...new Set(all.map(r => r.key))].sort().map(key => <option key={key}>{key}</option>)}
            </select>
            <div className="workspace-segment">
                <button aria-pressed={!byPercent} onClick={() => setByPercent(false)}>Amount</button>
                <button aria-pressed={byPercent} onClick={() => setByPercent(true)}>Percent</button>
            </div>
        </div>
        <div className="inspection-table"><table aria-label="Quota headroom">
            <thead><tr><th>Resource</th>{grouped && <th>Namespace / quota</th>}<th>Used</th><th>Hard</th><th>Remaining ↑</th><th>Used %</th></tr></thead>
            <tbody>{rooms.map(({ quota, key, used, hard, remaining, fraction, usage, limit }) =>
                <tr key={quota.metadata.uid + '/' + key}>
                    <td className="wrap">{key}</td>
                    {grouped && <td className="wrap">{quota.metadata.namespace} / <ObjectLink kind="ResourceQuota" item={quota} /></td>}
                    <td>{used ?? '—'}</td><td>{hard}</td>
                    <td className={fraction != null && fraction <= .1 ? 'inspection-warning' : ''}>
                        {byPercent && fraction != null ? Math.round(fraction * 1000) / 10 + '%' : amount(key, remaining)}
                    </td>
                    <td><Bar value={usage} max={limit ?? 0} label={key} /> {fraction == null || limit === 0 ? '—' : Math.round((1 - fraction) * 100) + '%'}</td>
                </tr>)}</tbody>
        </table></div>
    </section>;
}

export function QuotaSummary({ read }: Group) {
    const quotas = useRelated('quota-headroom', true, read);
    return <><ReadNotice state={quotas} resource="quotas" />{quotas.value && <QuotaUsage grouped quotas={quotas.value} />}</>;
}

export function QuotaInspector({ quota, stale }: { quota: any; stale: boolean }) {
    const [open, setOpen] = useState(false);
    const m = quota.metadata;
    const events = useRelated<any[]>('admission/' + m.uid, !stale && open && !!m.namespace, () => ListEvents('', m.namespace));
    return <>
        <QuotaUsage quotas={[quota]} />
        {!stale && <section className="inspection-card">
            <button className="inspection-link" aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? 'Hide admission events' : 'Find admission events'}</button>
            {open && <>
                <p className="inspection-message">Returned events naming this quota in {m.namespace}. Admission failures may have no Event.</p>
                <ReadNotice state={events} resource="namespace events" />
                {events.value && <EventEntries events={events.value.filter(e => e.metadata?.namespace === m.namespace && quotaEvent(e, m.name))} />}
            </>}
        </section>}
    </>;
}

function Bounds({ rule }: { rule: any }) {
    const names = [...new Set(['min', 'defaultRequest', 'default', 'max', 'maxLimitRequestRatio']
        .flatMap(field => Object.keys(rule[field] ?? {})))].sort();
    const [name, setName] = useState(names[0]);
    const [request, setRequest] = useState<string>();
    if (!names.length) return <p className="inspection-message">No resource bounds reported.</p>;
    const text = request ?? rule.defaultRequest?.[name] ?? rule.min?.[name] ?? '';
    const markers = [
        ['Minimum', rule.min?.[name]], ['Default request', rule.defaultRequest?.[name]],
        ['Default limit', rule.default?.[name]], ['Maximum', rule.max?.[name]], ['Request', text],
    ];
    const ceiling = Math.max(...markers.map(([, v]) => quantity(v) ?? 0), 0);
    const result = limitVerdict(rule, name, text);
    return <>
        <div className="inspection-line">
            <h3>{rule.type}</h3>
            <select aria-label={rule.type + ' resource'} className="workspace-control" value={name} onChange={e => {
                setName(e.target.value); setRequest(undefined);
            }}>{names.map(n => <option key={n}>{n}</option>)}</select>
            <label className="text-xs">Request <input className="data-field w-28" aria-label={rule.type + ' request'} value={text}
                onChange={e => setRequest(e.target.value)} /></label>
        </div>
        {markers.map(([label, value]) => <div key={label} className="policy-bound">
            <span>{label}</span>
            {quantity(value) == null || ceiling <= 0 ? <span /> : <div className="policy-range" aria-hidden>
                <i style={{ left: Math.max(0, quantity(value)! / ceiling * 100) + '%' }} />
            </div>}
            <code>{value || '—'}</code>
        </div>)}
        <p className={result === 'Within bounds' ? 'inspection-good mt-2' : 'inspection-message warning'} role="status">
            {result}{rule.maxLimitRequestRatio?.[name] && ' · Max limit/request ratio ' + rule.maxLimitRequestRatio[name]}
        </p>
    </>;
}

export function LimitPreview({ item }: { item: any }) {
    const rules: any[] = item.spec?.limits || [];
    const groups = [...new Set(rules.map(r => r.type))];
    const [group, setGroup] = useState(groups[0]);
    if (!groups.length) return null;
    return <section className="inspection-card">
        <div className="inspection-line"><h3>Compare request</h3>
            <div className="workspace-segment">{groups.map(type =>
                <button aria-pressed={type === group} key={type} onClick={() => setGroup(type)}>{type === 'PersistentVolumeClaim' ? 'Claim' : type}</button>)}
            </div>
        </div>
        {rules.map((rule, i) => <div key={i} hidden={rule.type !== group}><Bounds rule={rule} /></div>)}
        <p className="inspection-message">Local comparison of the selected quantity. Other rules and admission settings may apply.</p>
    </section>;
}

export function LeaseClock({ leases }: { leases: any[] }) {
    const visible = useTabActive();
    const [now, setNow] = useState(Date.now);
    const [fixed, setFixed] = useState(false);
    const [past, setPast] = useState(false);
    useEffect(() => {
        if (fixed || !visible) return;
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [fixed, visible]);
    const times = leases.map(lease => ({ lease, ...leaseTiming(lease, now) }))
        .filter(r => !past || r.skew || (r.left ?? 1) <= 0)
        .sort((a, b) => (a.left ?? Infinity) - (b.left ?? Infinity));
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Renewal estimates</h3>
            {leases.length > 1 && <button className="workspace-control" aria-pressed={past} onClick={() => setPast(!past)}>Past due or skew</button>}
            <button className="workspace-control" aria-pressed={fixed} onClick={() => { setNow(Date.now()); setFixed(!fixed); }}>
                {fixed ? 'Resume clock' : 'Freeze time'}</button>
        </div>
        <p className="inspection-message">{fixed ? 'Frozen' : 'Local clock'} · <time>{new Date(now).toISOString()}</time></p>
        <div className="inspection-table" tabIndex={0} role="region" aria-label="Lease timing"><table aria-label="Lease timing">
            <thead><tr>{leases.length > 1 && <th>Namespace / lease</th>}<th>Holder</th><th>Renewal</th><th>Duration</th><th>Estimated expiry</th></tr></thead>
            <tbody>{times.map(({ lease, label, elapsed, skew, expiry, left }) => <tr key={lease.metadata.uid}>
                {leases.length > 1 && <td className="wrap">{lease.metadata.namespace} / <ObjectLink kind="Lease" item={lease} /></td>}
                <td className="wrap">{lease.spec?.holderIdentity || 'No holder'}</td>
                <td className="wrap">{lease.spec?.renewTime || '—'}
                    {elapsed != null && <div>{Math.abs(elapsed).toFixed(1)}s {skew ? 'ahead' : 'ago'}</div>}</td>
                <td>{lease.spec?.leaseDurationSeconds != null ? lease.spec.leaseDurationSeconds + 's' : '—'}</td>
                <td className="wrap">{expiry != null ? new Date(expiry).toISOString() : '—'}
                    <div className={skew || (left ?? 1) <= 0 ? 'inspection-warning' : ''}>{label}</div></td>
            </tr>)}</tbody>
        </table></div>
        {!times.length && <p className="inspection-message">No matching leases.</p>}
        <p className="inspection-message">Estimate from the recorded renewal and duration. Refresh the snapshot to check for later renewals or a holder change.</p>
    </section>;
}

export function LeaseSummary({ read }: Group) {
    const result = useRelated('lease-clock', true, read);
    return <><ReadNotice state={result} resource="leases" />{result.value && <LeaseClock leases={result.value} />}</>;
}

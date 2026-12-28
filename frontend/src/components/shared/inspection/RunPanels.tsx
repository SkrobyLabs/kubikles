import React, { useMemo, useState } from 'react';
import { ListJobs, ListPods } from 'wailsjs/go/app/App';
import { formatCountdown } from '~/features/workloads/cronjobs/semantics';
import { ReadNotice, useRelated } from './related';
import { ObjectLink } from './ObjectLink';
import { PodLogLink } from './PodLogLink';
import { RelatedEvents } from './EventTrail';
import { belongsTo } from './observations';
import { attempts, elapsed, jobRange, scheduledTimes } from './runs';

function RunLength({ ms, max }: { ms: number | null; max: number }) {
    if (ms == null) return <>—</>;
    return <span className="run-length" title={ms.toLocaleString() + ' ms'}>
        <span className="inspection-bar"><span style={{ width: `${max ? 100 * ms / max : 0}%` }} /></span>
        {ms < 1000 ? ms + ' ms' : formatCountdown(ms)}
    </span>;
}

export function JobAttempts({ job }: { job: any }) {
    const meta = job.metadata;
    const pods = useRelated<any[]>(`runs/${meta.uid || meta.name}`, !!meta.namespace, async () =>
        ((await ListPods('', meta.namespace)) || []).filter((pod: any) => belongsTo(pod, job, 'Job')));
    const [limit, setLimit] = useState(25);
    const [onlyFailures, setOnlyFailures] = useState(false);
    const [chosen, choose] = useState<string>();
    const rows = useMemo(() => attempts(pods.value || []).map(attempt => ({
        ...attempt, id: [attempt.pod.metadata.uid, attempt.container, attempt.previous, attempt.started].join('/'),
        ms: elapsed(attempt.started, attempt.ended, attempt.pod.status?.phase === 'Running', pods.fetched || Date.now()),
    })), [pods.value, pods.fetched]);
    const filtered = onlyFailures ? rows.filter(a => a.failed) : rows;
    const max = filtered.reduce((longest, r) => Math.max(longest, r.ms ?? 0), 0);
    const active = filtered.find(a => a.id === chosen) || filtered.find(a => a.failed);
    return <section className="inspection-card" aria-label="Job attempts">
        <div className="inspection-line">
            <h3>Retained attempts · {filtered.length}</h3>
            <button className="workspace-control" aria-pressed={onlyFailures} onClick={() => setOnlyFailures(!onlyFailures)}>Failures only</button>
            <button className="inspection-link" onClick={pods.reload}>Refresh attempts</button>
        </div>
        <ReadNotice state={pods} resource="Job pods" />
        {pods.value && !filtered.length && <p className="inspection-message">No matching attempts in retained pods.</p>}
        {filtered.length > 0 && <>
            <p className="inspection-message">Current and last terminated containers reported by each pod. Duration bars compare the longest visible attempt at refresh.</p>
            <div className="inspection-table"><table>
                <thead><tr><th>Pod / container</th><th>Result</th><th>Exit</th><th>Duration</th></tr></thead>
                <tbody>{filtered.slice(0, limit).map(a => <tr key={a.id} data-highlight={a.id === active?.id}>
                    <td><button className="inspection-link" onClick={() => choose(a.id)}>
                        {a.pod.metadata.name}{a.container && ' / ' + a.container}{a.previous && ' · previous'}
                    </button></td>
                    <td className={a.failed ? 'inspection-warning' : ''}>{a.reason || 'Unknown'}</td>
                    <td>{a.code ?? '—'}</td>
                    <td><RunLength ms={a.ms} max={max} /></td>
                </tr>)}</tbody>
            </table></div>
            {filtered.length > limit && <button className="inspection-link" onClick={() => setLimit(n => n + 50)}>More attempts</button>}
        </>}
        {active && <div className="mt-3" key={active.id}>
            <div className="inspection-line">
                <ObjectLink item={active.pod} kind="Pod" />
                <strong>{active.container} · {active.reason || 'Unknown'}</strong>
                {active.code != null && <span>Exit {active.code}</span>}
                {!!active.signal && <span>Signal {active.signal}</span>}
                <PodLogLink item={active.pod} container={active.container} previous={active.previous} />
            </div>
            {active.message && <p className="inspection-message">{active.message}</p>}
            <p className="inspection-message">{active.started || 'Start unknown'} → {active.ended || 'Finish unknown'}</p>
            <RelatedEvents kind="Pod" item={active.pod} />
        </div>}
    </section>;
}

export function CronHistory({ cron }: { cron: any }) {
    const spec = cron.spec || {};
    const { namespace, uid, name } = cron.metadata;
    const [index, step] = useState(0);
    const [limit, setLimit] = useState(20);
    const [now, reset] = useState(Date.now);
    const history = useRelated<any[]>(`schedule/${uid || name}`, !!namespace, async () =>
        ((await ListJobs('', namespace)) || []).filter((job: any) => belongsTo(job, cron, 'CronJob')));
    const projection = useMemo(() => {
        try {
            const dates = scheduledTimes(spec, now);
            const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long', timeZone: spec.timeZone || 'UTC' });
            return dates.map(date => ({ timestamp: date.toISOString(), text: dateFormat.format(date) }));
        } catch { return []; }
    }, [spec.schedule, spec.timeZone, now]);
    const rows = useMemo(() => (history.value || []).map(job => {
        const range = jobRange(job);
        return { job, ...range, ms: elapsed(range.start, range.end, range.active, history.fetched || now) };
    }).sort((a, b) => String(b.start || b.job.metadata.creationTimestamp).localeCompare(a.start || a.job.metadata.creationTimestamp)), [history.value, history.fetched, now]);
    const max = rows.reduce((longest, r) => Math.max(longest, r.ms || 0), 0);
    const concurrent = cron.status?.active?.length ?? 0;
    return <section className="inspection-card" aria-label="Schedule and owned Jobs">
        <div className="inspection-line">
            <h3>Schedule preview</h3>
            <button className="inspection-link" onClick={() => { reset(Date.now()); step(0); history.reload(); }}>Refresh preview</button>
        </div>
        <p>{spec.schedule} · {spec.timeZone || 'Controller zone unknown · preview in UTC'}</p>
        <p className="inspection-message">Concurrency · {spec.concurrencyPolicy || 'Allow'} · {concurrent} active</p>
        {spec.suspend && <p className="inspection-message warning">Suspended · Times show the schedule if resumed.</p>}
        {concurrent > 0 && spec.concurrencyPolicy === 'Forbid' && <p className="inspection-message warning">A run still active at the next time will block the new run.</p>}
        {concurrent > 0 && spec.concurrencyPolicy === 'Replace' && <p className="inspection-message warning">A run still active at the next time is scheduled for replacement.</p>}
        {projection[index] ? <>
            <div className="inspection-line">
                <button className="workspace-control" disabled={!index} onClick={() => step(index - 1)}>Earlier</button>
                <time dateTime={projection[index].timestamp} title={projection[index].timestamp} className="mr-auto">
                    {projection[index].text}
                </time>
                <button className="workspace-control" disabled={index === projection.length - 1} onClick={() => step(index + 1)}>Later</button>
            </div>
            <p className="inspection-message">Projection {index + 1} / {projection.length} · {projection[index].timestamp}</p>
        </> : <p className="inspection-message warning">No projection available. Check the schedule and time zone.</p>}
        <h3>Owned Jobs · {rows.length}</h3>
        <ReadNotice resource="Jobs" state={history} />
        {history.value && !rows.length && <p className="inspection-message">No retained Jobs with this owner UID.</p>}
        {rows.length > 0 && <div className="inspection-table">
            <table><thead><tr><th>Job</th><th>Succeeded</th><th>Active</th><th>Failed</th><th>Duration</th></tr></thead>
                <tbody>{rows.slice(0, limit).map(({ job, ms }) => <tr key={job.metadata.uid}>
                    <td><ObjectLink kind="Job" item={job} /></td>
                    <td>{job.status?.succeeded ?? 0}</td><td>{job.status?.active ?? 0}</td><td>{job.status?.failed ?? 0}</td>
                    <td><RunLength ms={ms} max={max} /></td>
                </tr>)}</tbody>
            </table>
            {rows.length > limit && <button className="inspection-link" onClick={() => setLimit(n => n + 50)}>More Jobs</button>}
        </div>}
    </section>;
}

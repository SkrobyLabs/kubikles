import { CronExpressionParser } from 'cron-parser';
import { jobEndTime } from '~/features/workloads/jobs/semantics';

export function scheduledTimes(spec: any, now: number, limit = 10) {
    if (!spec?.schedule) return [];
    const expression = CronExpressionParser.parse(spec.schedule, {
        currentDate: new Date(now), tz: spec.timeZone || 'UTC',
    });
    return Array.from({ length: limit }, () => expression.next().toDate());
}

interface Attempt {
    pod: any; container?: string; previous: boolean; started?: string; ended?: string;
    code?: number; reason?: string; failed: boolean; signal?: number; message?: string;
}

export function attempts(pods: any[]) {
    return pods.flatMap<Attempt>(pod => {
        const states = [...(pod.status?.initContainerStatuses || []), ...(pod.status?.containerStatuses || [])];
        const entries = states.flatMap(state => {
            const terminated = state.state?.terminated;
            const previous = state.lastState?.terminated;
            return [
                ...(terminated ? [{ state: terminated, previous: false }] : []),
                ...(previous ? [{ state: previous, previous: true }] : []),
            ].map(attempt => ({
                pod, container: state.name as string, previous: attempt.previous,
                started: attempt.state.startedAt, ended: attempt.state.finishedAt,
                code: attempt.state.exitCode, reason: attempt.state.reason || attempt.state.message,
                failed: attempt.state.exitCode !== 0 || !!attempt.state.signal,
                signal: attempt.state.signal, message: attempt.state.message,
            }));
        });
        return entries.length ? entries : [{ pod, container: undefined, previous: false, started: pod.status?.startTime,
            ended: undefined, code: undefined, reason: pod.status?.reason || pod.status?.phase,
            failed: pod.status?.phase === 'Failed', signal: undefined, message: pod.status?.message }];
    }).sort((a, b) => Number(b.failed) - Number(a.failed) || String(b.ended || b.started).localeCompare(a.ended || a.started || ''));
}

export function jobRange(job: any) {
    return { start: job.status?.startTime, end: jobEndTime(job), active: (job.status?.active ?? 0) > 0 };
}

export function elapsed(start: string | undefined, end: string | undefined, active: boolean, now: number): number | null {
    if (!start || (!end && !active)) return null;
    const duration = (end ? Date.parse(end) : now) - Date.parse(start);
    return Number.isFinite(duration) && duration >= 0 ? duration : null;
}

import type { SemanticsMap } from '~/utils/columnSemantics';
import { getController, controllerRefText, templateContainers, firstImage, imageLines } from '../workloadSemantics';

/** "succeeded/completions" as the Completions column shows it. */
export const jobCompletions = (job: any): string => {
    const succeeded = job.status?.succeeded || 0;
    const completions = job.spec?.completions || '?';
    return `${succeeded}/${completions}`;
};

/** Type of the last condition, '-' without conditions. */
export const jobCondition = (job: any): string => {
    const conditions = job.status?.conditions || [];
    if (conditions.length === 0) return '-';
    const lastCondition = conditions[conditions.length - 1];
    return lastCondition.type || '-';
};

/** Run time in milliseconds: start to completion, or to now while the job has not completed. 0 before it started. */
export const jobEndTime = (job: any): string | undefined => job.status?.completionTime ||
    job.status?.conditions?.find((c: any) => (c.type === 'Failed' || c.type === 'Complete') &&
        c.status === 'True' && c.lastTransitionTime)?.lastTransitionTime;

export const jobDurationMs = (job: any): number => {
    const start = job.status?.startTime;
    const end = jobEndTime(job);
    if (!start) return 0;
    return (end ? new Date(end) : new Date()).getTime() - new Date(start).getTime();
};

/** The Duration column text, null before the job started. Counts to now while it has not completed. */
export const formatJobDuration = (startTime: string | undefined, completionTime: string | undefined, now: number = Date.now()): string | null => {
    if (!startTime) return null;
    const endTime = completionTime ? new Date(completionTime) : new Date(now);
    const duration = Math.floor((endTime.getTime() - new Date(startTime).getTime()) / 1000);
    if (duration < 60) return `${duration}s`;
    if (duration < 3600) return `${Math.floor(duration / 60)}m ${duration % 60}s`;
    return `${Math.floor(duration / 3600)}h ${Math.floor((duration % 3600) / 60)}m`;
};

/**
 * The Duration text and the time until it changes, for a clock that keeps running: a job without a
 * completion time counts to now, so its text changes every second below an hour (the text shows
 * seconds up to then) and every minute above. A finished or unstarted job never changes (null).
 */
export const liveJobDuration = (
    startTime: string | undefined,
    completionTime: string | undefined,
    now: number = Date.now(),
): { text: string | null; nextChangeMs: number | null } => {
    if (!startTime) return { text: null, nextChangeMs: null };
    const text = formatJobDuration(startTime, completionTime, now);
    if (completionTime) return { text, nextChangeMs: null };
    const elapsed = now - new Date(startTime).getTime();
    if (!Number.isFinite(elapsed)) return { text, nextChangeMs: null };
    const unit = elapsed < 3600_000 ? 1000 : 60_000;
    return { text, nextChangeMs: unit - (((elapsed % unit) + unit) % unit) };
};

/**
 * Sort/filter semantics of the Job list columns. The legacy list gives the name, namespace,
 * completions and condition columns no getValue (their sort key is the missing property of the
 * object, undefined for every row), which is kept as it is.
 */
export const jobSemantics = {
    name: {},
    namespace: {},
    completions: {},
    condition: {},
    succeeded: { getValue: (job: any) => job.status?.succeeded ?? 0 },
    active: { getValue: (job: any) => job.status?.active ?? 0 },
    failed: { getValue: (job: any) => job.status?.failed ?? 0 },
    age: { getValue: (job: any) => job.metadata?.creationTimestamp },
    controlledBy: { getValue: (item: any) => getController(item)?.kind || '' },
    parallelism: { getValue: (job: any) => job.spec?.parallelism ?? 1 },
    backoffLimit: { getValue: (job: any) => job.spec?.backoffLimit ?? 6 },
    activeDeadline: { getValue: (job: any) => job.spec?.activeDeadlineSeconds ?? 0 },
    startTime: { getValue: (job: any) => job.status?.startTime || '' },
    duration: { getValue: jobDurationMs },
    image: { getValue: (job: any) => firstImage(templateContainers(job)) },
    /** Not columns of the list: the view's display-only cells (the legacy renders read the object). */
    completionsText: { getValue: jobCompletions, filterable: false },
    conditionText: { getValue: jobCondition, filterable: false },
    completionTime: { getValue: (job: any) => jobEndTime(job) || '', filterable: false },
    imageList: { getValue: (job: any) => imageLines(templateContainers(job)), filterable: false },
    controllerRef: { getValue: controllerRefText, filterable: false },
} satisfies SemanticsMap;

import { CronExpressionParser } from 'cron-parser';
import type { SemanticsMap } from '~/utils/columnSemantics';

/** The time until a future moment, in the two largest units that matter (the reverse of formatAge). */
export const formatCountdown = (milliseconds: number): string => {
    const seconds = Math.floor(milliseconds / 1000);
    if (seconds < 60) return `${seconds}s`;

    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m`;

    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    if (hours < 24) {
        return remainingMinutes > 0 ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
    }

    const days = Math.floor(hours / 24);
    const remainingHours = hours % 24;
    return remainingHours > 0 ? `${days}d ${remainingHours}h` : `${days}d`;
};

/** The next run of a cron job as a time in milliseconds, or the text that stands in for it. */
export const nextRunOf = (cronJob: any, now: Date = new Date()): { at: number; text: string } => {
    if (cronJob.spec?.suspend || false) return { at: 0, text: 'Suspended' };

    const schedule = cronJob.spec?.schedule;
    if (!schedule) return { at: 0, text: 'No schedule' };

    try {
        // Kubernetes uses the standard 5-field cron format (minute hour day month weekday).
        const interval = CronExpressionParser.parse(schedule, { currentDate: now, tz: cronJob.spec?.timeZone || 'UTC' });
        const nextRun = interval.next().toDate();
        return { at: nextRun.getTime(), text: formatCountdown(nextRun.getTime() - now.getTime()) };
    } catch (err: any) {
        console.error('Failed to parse cron schedule:', { schedule, error: err.message, stack: err.stack });
        return { at: 0, text: 'Invalid schedule' };
    }
};

/** The Next Run text of a cron job at this moment ("Suspended", "No schedule", "Invalid schedule" or the time left). */
export const calculateNextRun = (cronJob: any): string => nextRunOf(cronJob).text;

const containersOf = (cronJob: any): any[] => cronJob.spec?.jobTemplate?.spec?.template?.spec?.containers || [];

/** Sort/filter semantics of the CronJob list columns. */
export const cronJobSemantics = {
    name: { getValue: (item: any) => item.metadata?.name },
    namespace: { getValue: (item: any) => item.metadata?.namespace },
    schedule: { getValue: (item: any) => item.spec?.schedule || '' },
    timeZone: { getValue: (cronJob: any) => cronJob.spec?.timeZone || '' },
    suspend: { getValue: (item: any) => (item.spec?.suspend ? 'Yes' : 'No') },
    lastRun: { getValue: (item: any) => item.status?.lastScheduleTime || '' },
    nextRun: { getValue: (item: any) => calculateNextRun(item) },
    age: { getValue: (item: any) => item.metadata?.creationTimestamp },
    activeJobs: { getValue: (item: any) => (item.status?.active || []).length },
    concurrencyPolicy: { getValue: (item: any) => item.spec?.concurrencyPolicy || 'Allow' },
    successfulJobsLimit: { getValue: (item: any) => item.spec?.successfulJobsHistoryLimit ?? 3 },
    failedJobsLimit: { getValue: (item: any) => item.spec?.failedJobsHistoryLimit ?? 1 },
    image: { getValue: (item: any) => containersOf(item)[0]?.image || '' },
    /** Not columns of the list: the view's display-only cells (the legacy renders read the object). */
    nextRunAt: { getValue: (item: any) => nextRunOf(item).at, filterable: false },
    imageList: { getValue: (item: any) => containersOf(item).map((c: any) => c.image).join('\n'), filterable: false },
} satisfies SemanticsMap;

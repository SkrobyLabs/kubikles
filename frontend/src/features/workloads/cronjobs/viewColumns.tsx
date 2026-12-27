import React from 'react';
import { EllipsisVerticalIcon, CheckCircleIcon } from '@heroicons/react/24/outline';
import MenuBound from '~/components/shared/MenuBound';
import { LiveText, type LiveValue } from '~/components/shared/LiveText';
import { formatAge } from '~/utils/formatting';
import { defineViewColumns, type ViewColumn } from '~/lib/views/viewColumns';
import CronJobActionsMenu from './CronJobActionsMenu';
import { formatCountdown } from './semantics';

/** Columns whose cells other columns render from (never shown as columns); always projected. */
export const CRONJOB_PINNED_COLUMNS = ['nextRunAt', 'imageList'] as const;

/** Schema columns the list hides until the user shows them. */
export const CRONJOB_HIDDEN_BY_DEFAULT = [
    'activeJobs', 'concurrencyPolicy', 'successfulJobsLimit', 'failedJobsLimit', 'image', 'nextRunAt', 'imageList',
] as const;

export interface CronJobViewColumnDeps {
    onViewLogs: (item: any) => void;
    onEditYaml: (item: any) => void;
    onShowDependencies: (item: any) => void;
    onRunNow: (item: any) => void;
    onSuspend: (item: any) => void;
    onDelete: (item: any) => void;
}

/**
 * What the actions of a cron job need from its row: the identity and the suspend flag (the menu
 * offers Suspend or Resume by it, and the toggle flips it). Everything else they use is the name
 * and namespace; details are fetched as an object when opened.
 */
export function cronJobFromRow(item: any): any {
    return { metadata: item.metadata, spec: { suspend: item.cells?.suspend === 'Yes' } };
}

/**
 * The Next Run text and the time until it changes, counted on the client from the instant of the
 * next run: the backend re-evaluates the instant on its time tick (about every 30 seconds) and
 * when the cron job changes. Once the instant has passed the text is "now" until the new instant
 * arrives. Without an instant (suspended, no or invalid schedule) the cell's own text is shown.
 * The count uses the browser's clock; in server mode it may differ from the server's.
 */
export function liveNextRun(nextRunAt: number, fallback: string, now: number = Date.now()): LiveValue {
    if (!(nextRunAt > 0)) return { text: fallback, nextChangeMs: null };
    const remaining = nextRunAt - now;
    if (remaining <= 0) return { text: 'now', nextChangeMs: 1000 };
    const unit = remaining < 60_000 ? 1000 : 60_000;
    return { text: formatCountdown(remaining), nextChangeMs: (remaining % unit) + 1 };
}

const dash = <span className="text-gray-500">-</span>;

/** Presentation of the windowed CronJob list; data semantics come from the generated schema. */
export function buildCronJobViewColumns(deps: CronJobViewColumnDeps): ViewColumn[] {
    return defineViewColumns('cronjobs', [
        { key: 'name', label: 'Name', render: item => item.metadata.name },
        { key: 'namespace', label: 'Namespace', render: item => item.metadata.namespace },
        { key: 'schedule', label: 'Schedule', render: item => <span className="font-mono text-xs">{item.cells.schedule || '-'}</span> },
        { key: 'timeZone', label: 'Time zone', render: item => item.cells.timeZone || 'Controller · UTC preview' },
        {
            key: 'suspend',
            label: 'Suspended',
            render: item => (item.cells.suspend === 'Yes' ? <CheckCircleIcon className="h-5 w-5 text-green-400" /> : <span className="text-gray-500">-</span>),
        },
        // An age text of the timestamp the cell holds, which the list keeps ticking.
        { key: 'lastRun', label: 'Last Run', render: item => (item.cells.lastRun ? formatAge(item.cells.lastRun) : 'Never') },
        {
            key: 'nextRun',
            label: 'Next Run',
            render: item => {
                const at = item.cells.nextRunAt;
                if (!(at > 0)) return item.cells.nextRun;
                return (
                    <LiveText
                        inputsKey={`${at}|${item.cells.nextRun}`}
                        compute={() => liveNextRun(at, item.cells.nextRun)}
                    />
                );
            },
        },
        { key: 'age', label: 'Age', render: item => formatAge(item.cells.age ?? undefined) },
        // Hidden by default columns
        { key: 'activeJobs', label: 'Active Jobs', defaultHidden: true, render: item => item.cells.activeJobs },
        { key: 'concurrencyPolicy', label: 'Concurrency', defaultHidden: true, render: item => item.cells.concurrencyPolicy },
        { key: 'successfulJobsLimit', label: 'Keep Success', defaultHidden: true, render: item => item.cells.successfulJobsLimit },
        { key: 'failedJobsLimit', label: 'Keep Failed', defaultHidden: true, render: item => item.cells.failedJobsLimit },
        {
            key: 'image',
            label: 'Image',
            defaultHidden: true,
            render: item => {
                const images: string[] = item.cells.imageList ? item.cells.imageList.split('\n') : [];
                if (images.length === 0) return '-';
                if (images.length === 1) return <span title={images[0]}>{images[0].split('/').pop()}</span>;
                return <span title={images.join('\n')}>{images.length} images</span>;
            },
        },
        { key: 'nextRunAt', label: 'Next Run At', defaultHidden: true, render: item => (item.cells.nextRunAt > 0 ? new Date(item.cells.nextRunAt).toISOString() : dash) },
        { key: 'imageList', label: 'Images', defaultHidden: true, render: item => item.cells.imageList },
    ], [{
        key: 'actions',
        label: <EllipsisVerticalIcon className="h-5 w-5" />,
        align: 'center',
        render: (item: any) => {
            const cronJob = cronJobFromRow(item);
            return (
                <MenuBound
                    as={CronJobActionsMenu}
                    menuId={`cronjob-${item.metadata.uid}`}
                    cronJob={cronJob}
                    onViewLogs={() => deps.onViewLogs(cronJob)}
                    onEditYaml={() => deps.onEditYaml(cronJob)}
                    onShowDependencies={() => deps.onShowDependencies(cronJob)}
                    onRunNow={() => deps.onRunNow(cronJob)}
                    onSuspend={() => deps.onSuspend(cronJob)}
                    onDelete={() => deps.onDelete(cronJob)}
                />
            );
        },
        isColumnSelector: true,
        disableSort: true,
    }]);
}
